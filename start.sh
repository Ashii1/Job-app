#!/bin/bash
set -e
: "${VNC_PASSWORD:?set VNC_PASSWORD}"
rm -f /tmp/.X99-lock
Xvfb :99 -screen 0 1280x900x24 &
sleep 2
x11vnc -display :99 -forever -shared -localhost -passwd "$VNC_PASSWORD" -quiet -bg
websockify --web /usr/share/novnc 6080 localhost:5900 &
DISPLAY=:99 exec npm start
