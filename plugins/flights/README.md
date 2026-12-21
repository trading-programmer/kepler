# Flights

A price watch for the trips you are thinking about. In the **Flights** station you set up a search — from and to
(IATA codes), round trip or one-way, a few candidate outbound dates and (round trip) return dates, passengers, nonstop
only, carry-on — and the times a day it runs. Each run asks Google Flights for every date combination and keeps the
prices, so the station shows:

- the best option now: price, airlines, flight numbers, times, stops, and a link that opens it in Google Flights;
- the best price over time, with its median and the alert's line;
- the date matrix of the latest run — outbound × return, darker is cheaper, the cheapest ringed (click a cell for its
  flights);
- every run in a table.

With **Tell me when it is cheap** on, the assistant tells you (spoken at the PC, on the phone when you are away) when a
run's best price is the set percentage (15 % by default) below the median of that search's own history — once it has 7
runs, and only once per new low. Editing what a search looks for (route, dates, passengers, filters) starts its history
for the alert afresh. A search ends on its own once its last outbound date has passed; its history stays until you
delete it.

## Setup

The prices come from [fli](https://github.com/punitarani/fli), an open-source Python library that reads Google
Flights' public search page. Kepler runs it in a Python child process.

1. Install Python 3.10 or newer.
2. Install fli into that Python — **not** with `--user`: Kepler runs Python isolated (`python -I`), which leaves the
   user site-packages out.

   ```
   python -m pip install flights
   ```

   Or in a virtual environment of its own: `python -m venv C:\tools\fli`, then `C:\tools\fli\Scripts\pip install flights`,
   and give `C:\tools\fli\Scripts\python.exe` as the plugin's **Python** setting.
3. Switch the plugin on in the Marketplace and restart Kepler.
4. Open the Flights station: it checks Python and fli on its own; **Check Python** asks again.

Settings: **Python** (the command or path), **Currency** (EUR by default), **Market** — the country Google prices for
(empty: the one your connection seems to come from, which over a VPN may be another).

## What it can and cannot do

- **Requests**: each date pair costs two page loads on Google Flights a run (one for a one-way date) — about 2 MB each.
  A search has at most 30 pairs. fli has a date-range search, but since Google gated its calendar API (2026-08) it also
  loads one page per date and only knows fixed stay lengths, so it saves nothing here.
- **Nonstop** is asked of Google directly.
- **Carry-on** is kept with the search, but fli cannot ask Google for bag fees: its search-page transport ignores the
  bags filter, and the station says so under such a search. Add the airline's cabin-bag fee yourself.
- **Price level**: Google's own low / typical / high verdict is not given by fli, so the alert relies on the search's
  own history.
- Prices are the total for all passengers, in the currency you set.
- fli reads a public page, not an API: when Google changes it, fli breaks until it is updated
  (`python -m pip install -U flights`). The station shows the error of a failed run; nothing is made up meanwhile.

## What leaves the machine

The searches go from this PC to Google Flights (google.com), as your browser's would. Nothing else is sent anywhere.
