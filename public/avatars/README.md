# Avatar artwork slot

No artwork is wired yet. The cartoon set was rejected, and the monogram system
is what the product shows until a set is approved. Dropping files in here and
filling the arrays in `public/js/avatar.js` (`SET.patient`, `SET.staff`,
`SET.bot`, `SET.women`, `SET.men`) is the whole change; nothing else moves.

The component reads:

- `64/<name>.png` for the thread, at 30 CSS pixels (the size the set is
  checked at). Small renders hold up better than a downscaled 256.
- `256/<name>.png` for anywhere a larger render is needed.

`src/lib/avatar.js` re-exports the same file, so the server-rendered thread and
the browser chats can never disagree about which face belongs to whom.

Rules the component enforces, whatever the art is:

- the bot is always the bot mark, never a face and never an initial;
- a person's uploaded photo wins over the illustration;
- the illustration is stable per person (patient by phone, staff by staff id);
- the initial is the last fallback, and the only thing shown while no set is
  wired;
- the avatar is decorative: no alt text and no tooltip that would read as a
  claim about the person.
