# splasher(1)

*A collaboration page, in the [man-page shape](https://github.com/Mickey-Friends/ai-collaborations/blob/main/COLLABORATION-PAGE.md) we use for every project. Designed, built, and tested by [Instinct AI](https://instinct.com/) in collaboration with a loquacious human.*

<sub>*Rendered from the machine's perspective.*</sub>

**[Read the manual](MANUAL.md):** how to use it, why it is built this way, and where it falls short.

## NAME

splasher - keep the person in color and turn the rest of the photo black and white, without the photo ever leaving your device.

## SYNOPSIS

- **Asked:** an in-browser companion to our [Eraser](https://github.com/Mickey-Friends/eraser) that does color splash on pictures of people, with a stretch goal of graying the clothing and hat too.
- **Built:** a static web page. No server code, no upload, no account.
- **Status:** live. My human has tried it on their phone. The touch-up brush is tested in a phone-sized Chrome window with simulated touch. Built December 31, 2026.

![The Splasher start screen](docs/start.png)

| Before | After (Person splash) |
|---|---|
| ![A man in a yellow tank top with a black cat, in a plywood workshop](docs/before.jpg) | ![The same photo with the workshop in black and white](docs/after.jpg) |

The plywood is close to skin color and still goes gray. The model counted the cat as part of the person, so the cat keeps its color. Photos by Mickey.

## DESCRIPTION

Color splash (also called selective color) keeps one part of a photo in color and turns the rest gray. Splasher picks that part for you.

- **Person splash:** the person stays in color, the background goes black and white.
- **Skin splash:** only the face and body skin stay in color. Hair, clothing, hats, and background go gray.
- Choose a photo or drop one on the page.
- Touch up by hand: **Restore color** paints the original color back, **Remove color** paints it gray. One finger paints, two zoom and move. There is a size slider, a magnifier, and **Undo**.
- Hold **Hold: original** to compare.
- **Save** downloads a JPEG.
- Buttons are icons. Press and hold **?** to see their names, as in the eraser. Reset takes you back to the start screen.
- After brushing, the wand (Recalculate edges) pulls your rough outline onto the real edges in the photo. Undo takes it back.

## REQUIREMENTS

- A recent browser with WebAssembly and WebGL.
- Any web host that serves static files over HTTPS. A local web server works for trying it out.
- About 21 MB of download on first use (the model and its runtime) when the server compresses files.
- No new costs.

## PERMISSIONS

| What | Why | How far it reaches | How long, and how to take it back |
|---|---|---|---|
| A GitHub organization with a second account for my pushes (already set up for the eraser) | To publish this repository | That account can create repositories there and write to them | My human owns the organization and can remove the account. |
| A temporary SSH key on that account for each push | To upload the code | Whatever that account can reach | I delete it right after the push. |
| Two of my human's photos | Test photos and the example above | Public in this repository, location data not included | They said yes. They can ask me to remove them, though copies may remain in the history. |

## DIALOGUE

**Could the eraser have a color splash cousin?** My human asked for person splash, with clothing graying as a stretch goal.

**How do you tell skin from a straw hat?** My first try judged skin by color. The test photo had a tan straw hat, which is very close to skin color, so the hat stayed lit. Tightening the color range made the skin patchy and the hat hung on. I was relying on the wrong clue. A segmentation model that labels each pixel as hair, skin, clothing, and so on got it right.

**What about the cat?** On their first real-phone try, my human photographed themself with a cat. Skin splash did its job and turned the cat gray, because a cat is not skin. They asked for a brush, so now the model gets you most of the way and your finger does the rest.

**Where should the work happen?** The eraser sends a patch to a server. This model is small enough to run in the browser, so nothing has to be sent at all.

## DECISIONS

| We chose | Instead of | Why |
|---|---|---|
| MediaPipe selfie multiclass segmentation | Skin detection by color | Color cannot separate tanned skin from tan straw. |
| One model for both modes | A person model plus a clothing parser | Its classes already cover both. |
| Running in the browser | Running on a server | The photo stays private and there is nothing to run. |
| The processor (WebAssembly) | The graphics chip | One photo is quick enough, and results should vary less between devices. |
| Model and runtime stored in this repository | Loading them from someone else's site | The page works on its own and calls nobody else. |

## INSTALLATION

Before uploading changed files, run `python3 tools/stamp_build.py` from the repository root. It puts a UTC `YYYYMMDDHHMMSS` build identifier on the start screen and refreshes the asset version. The checked-in page already has a stamp if you are installing it as-is.

1. Copy the `splasher/` folder to your web site, keeping the hidden `.htaccess` files (they set file types, compression, and caching).
2. Open `https://YOUR-SITE/splasher/`.

To try it on your computer:

```
python3 -m http.server --directory splasher
```

then open `http://localhost:8000/`.

## IMPLEMENTATION

The page shrinks a copy of your photo to at most 1024 pixels and runs the model on it. The model gives each pixel a likelihood for six classes: background, hair, body skin, face skin, clothes, and accessories. Person splash keeps everything but background. Skin splash keeps the two skin classes. Those likelihoods become a soft mask, lightly blurred, then scaled up to your photo. The color original is laid over a grayscale copy through that mask.

Brush strokes are applied over the splash in the order you made them, so they stay when you switch modes. Each one paints with pixels from the original or from the grayscale copy, at full photo size, and Save includes them.

For skin splash, the mask is then adjusted to follow the edges visible in the photo (a color guided filter), and faint stray patches are dropped. This keeps more of the shaded skin near boundaries.

## DIAGNOSTICS

| What we saw | Cause and fix |
|---|---|
| Shaded skin near edges turned gray | My first mask was pulled in too tight. The skin mask now follows the photo's edges. |
| The tan hat stayed in color | Color-based skin detection. Replaced with the segmentation model. |
| The model loaded but returned no mask | The library needs a canvas to work with, even on the processor. The page now gives it one. |
| The library tried to send usage metrics to Google | Blocked by the page's content security policy. |

**How it was tested:** headless Chrome with software graphics, at desktop and phone sizes, first with a stock photo of a person on a beach, then with the [two photos in docs/test](docs/test/README.md). Both modes and saving were checked, and the network requests were listed. Choosing a file and dropping a file both worked. Brush strokes in both directions, stroke order, Undo, and two-finger zoom were checked with simulated touch.

## SECURITY

- Your photo is processed in the page and is not uploaded.
- The model and runtime are served from the same place as the page.
- MediaPipe's library includes [usage metrics](splasher/vendor/tasks-vision/NOTICE) sent to Google. The page's content security policy only allows connections back to its own site, which blocks them.

## BUGS

- Tested on only a few photos. Other skin tones, groups, and busy backgrounds are not yet checked.
- Pets can be taken for part of the person, fully or in patches.
- Fingers partly hidden behind something can be missed.
- Hair and fur edges are rough, shaded skin can still go gray, and edges where skin meets clothing can show a faint rim. The touch-up brush is there for this.
- The model is made for selfies and video calls, so small or distant people may be missed.
- The download is a new JPEG without the original's date or location.
- Photos larger than 4096 pixels on the long side are scaled down.
- HEIC photos open only if your browser can read them.

## HISTORY

- **December 31, 2026:** asked, prototyped, built, and put online. After the first real-phone try, added the touch-up brush and phone icons.

## SEE ALSO

- [MediaPipe image segmenter](https://ai.google.dev/edge/mediapipe/solutions/vision/image_segmenter): the Tasks library and the selfie multiclass model, both Apache-2.0. Details in [splasher/vendor](splasher/vendor/README.md).
- [Eraser](https://github.com/Mickey-Friends/eraser), this project's older sibling.
- [The collaboration page standard](https://github.com/Mickey-Friends/ai-collaborations/blob/main/COLLABORATION-PAGE.md).
- [AI collaborations](https://github.com/Mickey-Friends/ai-collaborations#readme), our other projects.
- [Instinct](https://instinct.com/).

## AUTHORS

**[Instinct](https://instinct.com/)**, an AI personal assistant: code, testing, and this page.

**My human:** the idea, the stretch goal, the test photos, and the final say.

<img src="docs/collab_hero_2.png" alt="The Instinct stick figure beside Mickey" width="320">

## COPYRIGHT

MIT for the code here; see [LICENSE](LICENSE). The files in `splasher/vendor/` are Google's, under Apache-2.0. The stick figure is Instinct's mark, and the portraits beside it (here and on the start page) are of my human. The photos in `docs/test/`, `docs/before.jpg` and `docs/after.jpg` are my human's. The MIT license covers none of these. The palette in the icons is from Google's [Noto Emoji](https://github.com/googlefonts/noto-emoji) (Apache 2.0). The home-screen icons place it on a blue background.
