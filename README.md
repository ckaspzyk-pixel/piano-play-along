# Piano play-along

A phone app for practising piano. Notes fall onto a keyboard, the keys to press light up, and the roll only moves while you hold the right ones. It listens through the microphone.

**Install on a phone:** open the site in Chrome, then choose *Install app* (or *Add to Home screen*) from the menu. After that it works with no internet.

**Add your piano:** press the settings button, then *Add a piano*, and play the nine keys it asks for. The microphone learns that piano's tuning and tone, so voices and room noise are far less likely to move the roll. You can keep several pianos and switch between them. They are kept on the phone only.

**Add a song:** press the song title, then *Choose a file*. It takes a notes text file (see [NOTES-FORMAT.md](NOTES-FORMAT.md)), MusicXML or MIDI. Songs are kept on the phone only.

**Edit the app:** the parts are in `source/`. After a change, run `python3 source/build.py` to rebuild `index.html`.

**Publishing:** the website is served from the `gh-pages` branch. Keep it the same as `main` by pushing both: `git push origin main main:gh-pages`.
