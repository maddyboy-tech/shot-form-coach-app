# Shot form coach

A website that watches a video of a basketball shot and says what to fix first. The video stays on your device: the tracking runs inside the browser.

## Screenshots

![Landing page drawn as a basketball court, with a button to choose a video](screenshots/home.png)

**How to film:** which angles each camera position can show.

![Filming tips beside a photo of a player about to shoot](screenshots/filming.png)

**Where the ranges come from:** each target range, with the studies behind it.

![Table of target ranges with reasons and links to studies](screenshots/ranges.png)

## The files

| File | function |
| --- | --- |
| `index.html` | The page itself: the text, layout and colours. |
| `app.js` | The manager. Reads the video, runs the trackers, and shows the results and the score. |
| `players.js` | Keeps several people in one video apart, and works out who is shooting. |
| `ball.js` | Follows the ball and measures how it leaves the hand. |
| `analysis.js` | The coach. Turns body points into angles, compares them with the target ranges (`CHECKS`), and writes the feedback. |
| `ranges.html` | The studies and reasons behind the target ranges. |
| `bounce.js` | The bouncing-ball loading bar. |
| `shooter.jpg` | The photo on the landing page. |
| `vendor/` | Ready-made tools from Google: the body tracker, the ball detector, and the code that runs them. Don't edit these. |

## Run it on your computer

 With [Python](https://www.python.org/downloads/) installed:

1. Open a terminal in this folder.
2. Run `python3 -m http.server` (on Windows, `py -m http.server`).
3. Open http://localhost:8000 in your browser.

## Credits

- `vendor/`: MediaPipe tasks-vision 0.10.14, the full pose model, and EfficientDet-Lite0 (int8). Apache 2.0.
- `shooter.jpg`: a frame from Mixkit video 44446, Mixkit Stock Video Free License.
