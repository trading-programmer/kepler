"""Flight prices from Google Flights through fli (pip package "flights"), for Kepler's Flights plugin.

Kepler runs it as `python -I fli_fetch.py` with one search as JSON on stdin and reads one JSON object from stdout:
  {"fli": "<version>", "ignored": ["bags"], "results": [{"out", "ret", "ok": true, "price", ...} | {"ok": false, "error"}]}
`--check` imports all a fetch needs and prints {"fli": "<version>", "python": "<version>"}; nothing is fetched.
What is missing is an {"error": ...} with its own exit code: 4 "python-too-old" (below 3.10, fli's own floor), 2
"fli-missing", 5 "fli-too-old" (without the search-page transport of 0.11); a search Kepler cannot read exits 3.
Python 2 or below 3.6 cannot parse this file at all: Kepler reads that SyntaxError as too old a Python.

Each date pair is one round-trip search with top_n=1: Google's outbound page carries every outbound's cheapest round-trip
total, so expanding only the cheapest outbound (one more page) finds the pair's best itinerary — two page fetches a pair,
one for a one-way date.
"""

import json
import logging
import platform
import sys

MIN_PYTHON = (3, 10)


def emit(stream, data):
    stream.write(json.dumps(data))
    stream.write("\n")
    stream.flush()


def leg_view(result):
    """One direction of an itinerary: when it leaves and lands (local airport time), its stops and flights."""
    first, last = result.legs[0], result.legs[-1]
    return {
        "depart": first.departure_datetime.isoformat(timespec="minutes"),
        "arrive": last.arrival_datetime.isoformat(timespec="minutes"),
        "from": first.departure_airport.name.removeprefix("_"),
        "to": last.arrival_airport.name.removeprefix("_"),
        "stops": result.stops,
        "minutes": result.duration,
        "airline": result.primary_airline_name or first.airline.value,
        "flights": [f"{leg.airline.name.removeprefix('_')} {leg.flight_number}" for leg in result.legs],
    }


def main():
    python = platform.python_version()
    if sys.version_info < MIN_PYTHON:
        emit(sys.stdout, {"error": "python-too-old", "python": python})
        return 4
    try:
        import importlib.metadata as metadata

        import fli  # noqa: F401
    except ImportError as e:
        emit(sys.stdout, {"error": "fli-missing", "python": python, "detail": str(e)})
        return 2
    version = metadata.version("flights")
    try:
        from fli.core.builders import build_flight_segments
        from fli.models import Airport, BagsFilter, FlightSearchFilters, MaxStops, PassengerInfo, SortBy
        from fli.search import SearchFlights
        from fli.search._tfs import unsupported_filters
    except ImportError as e:
        emit(sys.stdout, {"error": "fli-too-old", "fli": version, "python": python, "detail": str(e)})
        return 5
    if "--check" in sys.argv:
        emit(sys.stdout, {"fli": version, "python": python})
        return 0

    try:
        search = json.loads(sys.stdin.buffer.read().decode("utf-8"))
        origin, destination = Airport[search["origin"]], Airport[search["destination"]]
        passengers = PassengerInfo(adults=int(search["adults"]))
        combos = search["combos"]
    except (KeyError, ValueError, TypeError) as e:
        emit(sys.stdout, {"error": f"unreadable search: {type(e).__name__}: {e}"})
        return 3
    currency, country, language = search.get("currency") or None, search.get("country") or None, "en"

    # fli logs to the console; its lines belong in Kepler's log, stdout carries only the answer.
    out_stream, sys.stdout = sys.stdout, sys.stderr
    logging.basicConfig(level=logging.WARNING, stream=sys.stderr, format="%(levelname)s %(name)s: %(message)s")

    client = SearchFlights()
    ignored, results = set(), []
    for combo in combos:
        out, ret = combo["out"], combo.get("ret")
        try:
            segments, trip = build_flight_segments(origin, destination, out, ret)
            filters = FlightSearchFilters(
                trip_type=trip,
                passenger_info=passengers,
                flight_segments=segments,
                stops=MaxStops.NON_STOP if search.get("nonstop") else MaxStops.ANY,
                sort_by=SortBy.CHEAPEST,
                bags=BagsFilter(carry_on=True) if search.get("carryOn") else None,
            )
            ignored.update(unsupported_filters(filters))
            found = client.search(filters, top_n=1, currency=currency, language=language, country=country) or []
            if ret:
                priced = [pair for pair in found if pair[-1].price is not None]
                best = min(priced, key=lambda pair: pair[-1].price) if priced else None
                total = best[-1] if best else None
            else:
                priced = [f for f in found if f.price is not None]
                best = min(priced, key=lambda f: f.price) if priced else None
                total = best
            if best is None:
                results.append({"out": out, "ret": ret, "ok": True, "price": None})
                continue
            pair = best if isinstance(best, tuple) else (best,)
            results.append({
                "out": out,
                "ret": ret,
                "ok": True,
                "price": total.price,
                "currency": total.currency or currency,
                "outbound": leg_view(pair[0]),
                "inbound": leg_view(pair[1]) if len(pair) > 1 else None,
                "url": client.build_flight_booking_url(
                    best, currency=currency, language=language, country=country, passenger_info=passengers
                ),
            })
        except Exception as e:  # one date pair failing does not cost the others
            results.append({"out": out, "ret": ret, "ok": False, "error": f"{type(e).__name__}: {e}"[:400]})

    emit(out_stream, {"fli": version, "ignored": sorted(ignored), "results": results})
    return 0


if __name__ == "__main__":
    sys.exit(main())
