# Flights

Watches flight prices on Google Flights for the trips you set up, keeps their history, and tells you when one is clearly below its usual. Needs Python 3.10 or newer with the fli library on this computer.

## What it does

- In the **Flights** station you set up a search: from and to (IATA codes), round trip or one-way, a few candidate outbound and return dates, passengers, nonstop only, carry-on, and the times a day it runs.
- Each run asks Google Flights for every date combination and keeps the prices; a search ends on its own once its last outbound date has passed.
- The station shows the best option now (price, airlines, flight numbers, times, stops, a link to Google Flights), the best price over time with its median, the date matrix of the latest run (darker is cheaper, the cheapest ringed) and every run.
- With **Tell me when it is cheap** on, the assistant tells you — spoken at the PC, on the phone when you are away — when a run's best price is the set percentage (15 % by default) below the median of that search's own history: once it has 7 runs, and only once per new low. When the price has gone back near its usual, that deal is over and the next one is told again, new low or not. A run that could not price every date is not counted towards the usual price, unless the same dates are missing now.

## What you need

- **Python 3.10 or newer** (fli's own minimum) — from [python.org](https://www.python.org/downloads/) or your package manager.
- **fli** installed into that Python: `python -m pip install flights` (macOS and Linux: `python3 -m pip install flights`), **not** with `--user`.
- No account and no key.

## Cost

Free. Each date combination costs two page loads on Google Flights per run (one for a one-way date), about 2 MB each; a search has at most 30 combinations.

## Setup

1. Install Python 3.10 or newer. On Windows tick *Add python.exe to PATH* in the installer.
2. Install fli into that Python:

   ```
   python -m pip install flights
   ```

   On macOS and Linux it is `python3 -m pip install flights`. Not with `--user`: Kepler runs Python isolated (`python -I`), which leaves the user site-packages out. A virtual environment of its own works too: `python -m venv C:/tools/fli`, then `C:/tools/fli/Scripts/python -m pip install flights`, and give `C:/tools/fli/Scripts/python.exe` as the **Python** setting.
3. Switch the plugin on in the Marketplace and restart Kepler.
4. Press **Test connection** (Marketplace › Flights, or Settings): it names the fli and Python versions it found. The Flights station checks the same when it opens; **Check Python** there asks again.

### How Kepler finds Python

Kepler starts the interpreter named in the plugin's **Python** setting. Empty, that is `python` on Windows and `python3` on macOS and Linux, as found on the PATH of the process Kepler runs in. Give a command or a full path for any other — a virtual environment's, or one that is not on the PATH. A path is taken as it is: `~` is not expanded. Kepler never tries other interpreters on its own.

### When Python or fli is missing

Nothing is made up and nothing falls back to another source. Every check — the station, **Test connection**, each run — says what is missing and how to fix it:

- no Python under that name (or on Windows only the Microsoft Store's placeholder `python`): install Python, or give its path;
- a Python older than 3.10: give a newer one;
- fli not installed in that Python, or older than 0.11: the exact `pip install` command for that interpreter.

The station then shows these steps above the searches. A run that fails this way keeps the message as the search's last error and is tried again an hour later.

When Google itself gives no price for any date, the search is tried again after 1, 2, 4, 8 … hours, and always at its own times; **Run now** tries at once.

## What it can and cannot do

- **Nonstop** is asked of Google directly.
- **Carry-on** is kept with the search, but fli cannot ask Google for bag fees: its search-page transport ignores the bags filter, and the station says so under such a search. Add the airline's cabin-bag fee yourself.
- **Price level**: Google's own low / typical / high verdict is not given by fli, so the alert relies on the search's own history.
- **Date ranges**: fli's date search loads one page per date as well (Google gated its calendar API in 2026), so each combination is its own search.
- Prices are the total for all passengers, in the currency you set; the **Market** setting picks the country Google prices for (empty: the one your connection seems to come from, which over a VPN may be another).
- fli reads a public page, not an API: when Google changes it, fli breaks until it is updated (`python -m pip install -U flights`). The station shows the error of a failed run meanwhile.

## What leaves the machine

The searches go from this computer to Google Flights (google.com), as your browser's would. Nothing else is sent anywhere.
