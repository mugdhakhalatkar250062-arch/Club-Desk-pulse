# Club Desk

Club tasks kept getting lost in the group chat. I made this board to keep the event dates, owners, and updates in one place.

Run `npm run check` and then `npm start`. Open [Club Desk](http://127.0.0.1:3000/) and try one of the demo accounts. The first run loads three events into a local SQLite file. No packages to install.

Secretaries and leads can create events and add tasks. The sample tasks already have a few owners. Sign in as one of them to leave evidence or report what’s blocking their task. The activity tab keeps those updates. New tasks show up as unassigned.

- `public/` has the board and sign-in page.
- `src/` has the server, sign-in, and SQLite setup.
- `fixtures/` has the sample board and the meeting notes.

Set `PORT` for a different port. To open an alternate fixture, point `CLUB_FIXTURE` to a JSON file and set `CLUB_DB` to a new SQLite path or `:memory:`. The file uses the same shape as `fixtures/club.json`.

I left [notes](DEVLOG.md) and [ideas](IDEAS.md) for later.
