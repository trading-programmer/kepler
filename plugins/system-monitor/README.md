# System monitor

The machine's load in the orbit's System widget. Windows only.

## What it does

- The CPU over the last 10 minutes and the RAM in use, with the server's and its sessions' share of each.
- The three busiest other programs.
- Optionally reserves memory for the server, so a machine short of RAM does not page it out.

## Cost

Free. Sampling runs only while the widget is open: one PowerShell process, every 10 s.
