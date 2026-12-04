@echo off
cd /d "%~dp0"
echo Starting Pooru Scans. Keep this window open while you use the site.
echo Close this window (or press Ctrl+C) to stop it.
echo.
start "" "http://localhost:8787"
REM Optional Komga library (your own server, content you have the rights to). Remove REM and fill in to enable; see the top of server.mjs.
REM set POORU_KOMGA_URL=http://localhost:25600
REM set POORU_KOMGA_KEY=your-komga-api-key
REM set POORU_KOMGA_LANG=en
REM Chapter uploads (optional): set a long secret to enable the upload management screen (footer link). Needs 20+ characters; loopback only by default.
REM set POORU_ADMIN_TOKEN=change-me-to-a-long-random-secret
REM set POORU_DATA=D:\pooru-data
node server.mjs
echo.
echo The server stopped. If you saw an error above, copy it and send it to me.
pause
