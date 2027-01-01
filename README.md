# Job agent: setup from your phone
1. Rent an Ubuntu VPS (4 GB RAM). Connect with an SSH app such as Termius.
2. Install Docker and Tailscale on the server, and Tailscale on your phone.
3. Telegram: create a bot with @BotFather, send it a message, get your chat id from @userinfobot.
4. Upload this ZIP, unzip, `cp .env.example .env`, fill it in. GEMINI_MODEL: a current model name from Google AI Studio.
5. `docker compose up -d --build`, then `tailscale serve --bg 6080`. Set VIEW_URL to the address it prints, plus /vnc.html.
6. Open VIEW_URL once and log in to your job portals.
7. In Telegram: `/apply <job link>` with DRY_RUN=true. When results look right, set DRY_RUN=false and run `docker compose up -d`.

`data/` holds your resume, login session and answers. Never commit it.
