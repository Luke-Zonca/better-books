# Better Books

Better audio for books. A reading platform that keeps your library, remembers your place to the sentence, and reads aloud with natural, open-source voices that run entirely in your browser.

## Run it

```sh
./serve.sh
```

Then open <http://localhost:8000>.

It has to be served rather than opened as a file. Browsers block cookies, storage and the voice engines on `file://` pages. `serve.py` also sends the cross-origin isolation headers that let the voices use every CPU core. Without them, the Kokoro voices run on a single thread and can fall behind real time.

## What it does

- **Library.** Add `.epub` or `.txt` files (drag and drop, or choose a file), or paste text. Project Gutenberg books are cleaned up automatically. EPUB covers and chapter titles are kept. Books are stored in the browser (IndexedDB), so nothing is uploaded.
- **Saved positions.** Your chapter, paragraph and sentence are saved in a cookie per book (`bb_pos_<id>`), along with your reading preferences (`bb_prefs`). They are mirrored to localStorage in case cookies are blocked. The library opens on a "Continue reading" card.
- **Bookmarks.** Press <kbd>B</kbd>, or use the ribbon in the margin beside any paragraph. Bookmarks can carry notes and are listed in the bookmarks drawer.
- **A calm reading page.** A single centred column with generous margins, drop caps, chapter openers and room between lines. The top bar hides while you read. Choose Paper, Sepia, Night or Auto, three typefaces, and the text size, line spacing and page width.
- **Read aloud.** The current sentence is highlighted and followed on the page. Speed runs from 0.75× to 2×. There's a sleep timer, and lock-screen and media-key controls. Double-click any sentence to start reading from there.
- **Character voices.** Script-style text (`ROMEO: …`) automatically gets a distinct voice for each character, and you can change them.

## Voices

| Engine | Voices | Download | Licence |
| --- | --- | --- | --- |
| [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) | 28 US and UK voices, the most natural | 92 MB once, for all 28 | Apache 2.0 |
| [Piper](https://github.com/rhasspy/piper): single voices | 14 voices (Kristin, Norman, Cori, Linda, Joe, Alba…) | about 63 MB each | Public domain / CC0 / CC BY / Apache |
| Piper: reader collections | LibriTTS-R (904 readers), VCTK (109), Liverpool ARU (12), CMU Arctic (7) | about 77 MB per collection | CC BY 4.0 / CMU |
| Your device | whatever your OS provides | none | provided by your OS |

Only Piper voices whose training recordings are public domain or openly licensed are included. Voices trained on non-commercial (NC) or all-rights-reserved data were left out. Models are cached after the first download and then work offline.

Speed: Piper runs much faster than real time on any recent computer. Kokoro sounds more natural, but it needs the isolation headers from `serve.py` to keep up.

## Keyboard

| Key | Action |
| --- | --- |
| <kbd>Space</kbd> | Play / pause |
| <kbd>←</kbd> <kbd>→</kbd> | Previous / next sentence |
| <kbd>[</kbd> <kbd>]</kbd> | Previous / next chapter |
| <kbd>B</kbd> | Bookmark the current paragraph |
| <kbd>C</kbd> | Contents |
| <kbd>Esc</kbd> | Close panel / back to library |

## Files

```
index.html          page shell
css/app.css         themes and layout
js/app.js           library, reader, player, bookmarks, voice picker
js/store.js         IndexedDB (books, bookmarks) + cookies (positions, prefs)
js/parse.js         .txt / .epub import, chapter detection, sentence splitting
js/voices.js        voice catalogue
js/speech.js        speech controller (device + neural, caching, prefetch)
js/tts-worker.js    Kokoro + Piper inference in a Web Worker
js/samples.js       public-domain sample excerpts
serve.py / serve.sh local server with isolation headers
```
