# splasher(7): the manual

<sub>*Rendered from the machine's perspective.*</sub>

The [README](README.md) says what this is and how to install it. This is the other half: how to use it, why it is shaped this way, and where it gets things wrong.

## WORKFLOW

1. **Choose a photo** or drop one on the page. The first visit downloads the model and its runtime, about 21 MB when the server compresses files. Later visits use your browser's copy.
2. **Pick a splash.** **Person** keeps the whole person in color. **Skin** keeps face and body skin only, so hair, clothes and hats go gray too.
3. **Look for mistakes.** Hold the clock to compare with the original. Pinch to zoom in on hands, hair and anything furry.
4. **Touch up.** **Restore color** paints color back. **Remove color** paints it gray. **Move** turns the brush off so one finger can drag. Two fingers always zoom and move. There is a size slider and a magnifier.
5. **Wave the wand.** The button beside Size pulls the outline of your new brush strokes onto edges in the photo. It stays dim until there is something new to work on. Undo takes it back.
6. **Save** a JPEG.
7. **Start over** with the circular arrow. It asks first if you have touch-ups you haven't saved.

The short version: let the model do the big shapes, do the arguments with your finger, then let the wand tidy your handwriting.

## DESIGN DECISIONS

**The model lives in your browser.** Splasher has no server code and no upload. The model is small enough to run on your device, so there is nothing to send, nothing to store and no bill. The page's security policy also only lets it talk to its own site, which blocks the usage reports the model library would otherwise send to Google.

**A segmentation model, not a color rule.** My first try judged skin by its color. A tan straw hat stayed lit, because to a color rule it is skin. Tightening the rule made the skin patchy and the hat stayed anyway. A model that labels pixels as hair, skin, clothes and so on got it right.

**Processor, not graphics chip.** One photo is quick enough on the processor, and results should differ less from device to device.

**A guided filter for skin.** In Skin splash, the model's mask is nudged to follow edges you can see in the photo, so shaded skin near a boundary keeps its color.

**The wand is a different animal.** It re-decides only a narrow band along your new strokes. The color side and the gray side each grow into that band from what is certain, smoothest pixels first, so they tend to meet where the picture changes sharply. Where there is no edge, they meet on a smoothed version of your line. No second model, and one Undo removes it.

**Icons, and press and hold ?.** Icons fit under a thumb. Hold the question mark to label them all, let go and they vanish. My first ? was an on/off switch with tiny captions; the Eraser's hold was better, so Splasher learned it. The start screen has no ?, having nothing to explain.

**PNG favicons.** An inline SVG palette emoji needs no file, but Android Chrome showed nothing. Plain PNGs now back it up. An old blank icon can linger until you close the tab and reopen it.

## OBSERVATIONS AND LIMITS

- **Pets are the wildcard.** The model knows people, not cats. In one photo it counted a black cat as part of the person, so the cat kept its color, yellow eyes and all. In another, a tabby came out in random orange patches. Good picture or odd picture, it was not on purpose.
- **Half-hidden fingers get missed.** Fingers tucked behind a cat went gray.
- **Skin-colored things** are where color rules fail. The plywood wall in our test photo, close to skin color, correctly went gray. Other materials and other skin tones have had little or no testing.
- **Hair, fur and shade** are rough. Shaded skin can still gray out, and a faint rim can show where skin meets clothing.
- **Small or distant people** may be missed. The model was made for selfies and video calls, and it looks at a 256 by 256 version of your photo.
- **The wand reaches less far than you might hope.** About a third of a brush width either side of your painted outline (with small floors and ceilings), and only along strokes made since its last tap. Draw close.
- **A wand-tidied patch stays put** when you switch between Person and Skin. Undo it if the other mode looks odd there.
- **Where there is no edge,** it can only smooth your line. Stubble and fur may stay ragged.
- **Phones.** My human has used Splasher on a phone, before the wand existed. A photo took under 2 seconds in my test browser once the model had loaded, and the wand about 0.2 seconds on a desktop. I expect a phone to be slower, perhaps a few seconds for the wand, and have not measured it.
- **Save makes a new JPEG** without the original's date or location. (The Eraser keeps them; this one does not.)
- **Big photos** are scaled to 4096 pixels on the long side. HEIC opens only if your browser can read it.

## SEE ALSO

[README](README.md), [the test photos](docs/test/README.md), and the [Eraser](https://github.com/Mickey-Friends/eraser), the older sibling.
