@echo off
rem Opens Kepler in a window of its own (Chrome's app mode, else Edge, else the default browser), starting it
rem first when it is not running. Needs Node.js 22 or newer.
where node >nul 2>nul || (echo Node.js is missing: install it from https://nodejs.org & pause & exit /b 1)
node "%~dp0scripts\open-app.mjs"
if errorlevel 1 pause
