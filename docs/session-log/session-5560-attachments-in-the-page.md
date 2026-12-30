# Session 5560 — attachments in the page

Second of three pull requests for #8047: pictures, files and sound in the page. Pasting follows.

- **A picture keeps its place** while its bytes are read. Its width and height are kept on the device (`agaric:pictures:sizes`, the last 500), and an empty SVG of that size stands in, so the stylesheet that sizes the picture sizes its place too. The first time a device shows a picture it still moves the text.
- **Read aloud follows by where the last block is**, not by listening for scrolls: when the block just read is off the screen, the reader went elsewhere, and the next one does not call them back.
- **Escape during a resize** is taken on the window, before the block or a dialog hears it (`drag-escape.ts`), for a picture in the text and for an attached one. A cancelled pointer gives the drag up too; before, it saved the width under the finger.
- **A rename saves as its field goes away**, not on blur: the paperclip closes the list and keeps the focus where it was.
- **The level bar** has an audio context of its own beside the recorder's. When it cannot be made, the recording goes on without the bar.
- A picture pasted as `image.png` has no alt text now: every program's clipboard calls its picture that.

Already gone when looked at: the outline of a selected picture in the text (E12-30, by #8080), and the caret after a voice note is cancelled (W3-16, by #8088).

Left out: starting the recording at once, and a recorder that leaves the page usable.
