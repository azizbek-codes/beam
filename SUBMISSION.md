# Beam: GenHacks submission

## Devpost text

**Tagline:** Put a file on one screen. A whole room takes it with their cameras, with no internet, Wi-Fi or hotspot.

**Live demo:** https://azizbek-codes.github.io/beam/
**Code:** https://github.com/azizbek-codes/beam
**Team:** `[names]`

### Inspiration

A teacher has a lesson on a laptop. The students have phones. The classroom has no usable internet.

Most ways of sharing that file need the internet, an account or an app on every phone. But the devices are in the same room, and everyone can see the same screen.

`[One or two sentences: where you have seen this problem yourself.]`

### What it does

Beam turns a file into a stream of QR codes on a screen. Phones film the screen and rebuild the file. Nothing else is needed: no internet, no Wi-Fi, no hotspot, no app, no account.

The link is one way. The screen does not know who is watching, so another phone is no extra work for the sender. A student can join late, miss codes, and still finish.

It is a web page. Open it once while online, and after that it opens in airplane mode.

A camera is slow, so this suits worksheets, documents and photos. For a big file, such as a lesson video, Beam has a second way: one phone turns on its hotspot, the other phone or laptop joins, and two QR codes connect them directly. The hotspot is only a radio link between the two, so this works where nobody has internet. Nothing is compressed: a 4K video arrives as the same 4K video.

For someone far away, Beam works like the post. It makes a locked file, and a traveller keeps it in Beam on their phone and passes it to the receiver or to the next traveller. Carriers cannot open it. Only the sender's key does, and that needs no internet either. DakNet, described in 2004, did something similar for villages with buses and motorbikes.

For teachers there are two more tools. **Show on a board:** the board shows one code, the teacher's phone scans it, and a PDF, photo or slides appear; the phone turns the pages. The board needs no camera and never receives the file, only pictures of its pages. **Collect from several people:** everyone scans one screen and hands files in, and nobody sees what others sent. Both need a shared Wi-Fi or a hotspot, but no internet.

`[Which of these you used in your own test, and for what.]`

### How we built it

- The sender cuts the file into blocks and shows each one once. Every later code is a mix (XOR) of a random half of the blocks, so any new code can fill in for a missed one.
- The receiver treats each code as a linear equation and solves the system as they arrive. A CRC-32 checks the finished file.
- One code in eight carries the name, size and checksum, so a phone that joins late can catch up.
- For big files, we packed the connection details that a WebRTC server normally passes along into about 100 bytes, so two QR codes replace the server. Files are checked with SHA-256 and resume after a lost connection.
- Eight such connections carry different pieces at once, because a single one slows down sharply when the radio drops packets.
- The board has no camera to scan a reply, and we wanted no server. So the phone sends its 56-byte reply by choosing which of the board's network ports it greets; the board reads that from the browser's standard statistics.
- Locked files use AES-256-GCM with a key made from 16 random letters.
- There is no account and no email, because no server keeps anything.

It is plain HTML, CSS and JavaScript with no build step, on a static host. It was written with Claude.

`[What you decided, tested and changed yourself.]`

### Challenges

- **Reading was slow.** Our first phone test ran at about 1 KB a second. The QR reader was the weak part: with a little camera grain it mostly failed. We replaced it with ZXing in WebAssembly, which let us show larger codes, faster.
- **Big files were slow.** In our own test, 200 MB took about 10 minutes. We built a simulated bad radio link and saw the same speed there: one browser connection was using a small part of the link. With eight, the simulated link carried about seven times as much.
- **Larger files never finished** once codes were missed. The random generator (xorshift) is linear over GF(2), the same arithmetic the solver uses, so repair frames ran out of new information. Replacing it with splitmix32 fixed that.
- **Photos opened as text on Android.** Received files were saved without a type. Now the type travels with the file.

- **Two phones, one code.** When two people scanned the same sender's code, the second sometimes broke the first one's connection, about once in nine tries. Now the sender starts the encryption, towards the reply it scanned, and it no longer happens in our tests.
- **The key looked like a download code.** In our own test the sender passed on only the key, and the receiver typed it and waited for a file. Now the page names both things the receiver needs, and a key typed in the wrong place leads to the right one.

### What we tested

On real devices, with an earlier version:

- One Android phone (`[model]`) filmed a MacBook screen and received a 3.1 KB file in 4 seconds, then a file again with the internet off on both.

- An Android phone in airplane mode was reading a file of about 195 KB from a screen at 4.6 KB a second.

On real devices, with this version: `[phone models, file size, way and speed setting, seconds. If not tested, write "not tested yet".]`

On one computer, in Chromium:

- With a simulated camera that adds blur, grain, tilt and shake, a 30 KB file crossed at 5.5 KB a second on Normal and 11 on Fast. A 400 KB file took 28 seconds on Fast. With the browser slowed to a quarter of its speed, Normal dropped to 2.1 KB a second and Fast to 3.3. On the newest setting, Fastest, 150 KB crossed at 15 to 22. A real camera will be slower than the best figures.
- Two receivers filmed one screen at the same time, with no network link between the browsers.
- Over a virtual local network with no internet, a 10 GB file crossed in 3 minutes 14 seconds and arrived identical. A cut connection resumed. On a simulated radio link that loses 1% of packets, eight connections carried about 2.3 MB a second where one carried 0.34. These are a computer's speeds, not a phone's.
- A 600 MB locked file went through a third device and opened with the right key only.
- We recorded every packet of a transfer: neither the text in the file nor its name could be read.
- Files crossed between Chromium and Firefox in both directions, and WebKitGTK (Safari's engine family) received a file from the screen.
- With the site switched off and the browser restarted, Beam still opened in Chromium and Firefox.
- In simulation, a page was on the board 1.3 seconds after the camera saw the code, and came back by itself after the network was cut for 38 seconds. Ten simulated phones that scanned at the same moment were all connected after 9 seconds.
- 58 automated tests pass, including damaged data and hostile codes.

**Not tested yet:** the eight connections, the Fastest setting, locked files and anything above 200 MB on real phones, iPhones, Safari itself, Windows, several real phones at once, a projector, a real interactive board, and collecting files from a real class. `[Remove only what you have tested since.]`

### Limits

- Without a network the limit is 5 MB, and files under 500 KB work best. A camera cannot carry a 1 GB video in useful time.
- Big files need a link between the two devices: one phone's hotspot, or the same Wi-Fi.
- Nothing crosses a long distance by itself. Without internet, somebody has to carry the locked file.
- Anyone who can see the screen can take the file, unless the sender locks it with a key. The Wi-Fi way is encrypted. No outside expert has checked the security.
- Each phone has to open the page once with a connection before it can work offline.

### Earlier work

Sending files as animated QR codes is not a new idea: txqr, libcimbar and Decimen did it before us. PairDrop and Snapdrop send files between browsers using a server to connect them. No code was taken from them. Beam focuses on one case: one screen and a whole room, with nothing else available.

### What's next

Test with a real class and a projector, and measure how distance, light and screen size affect reading.

### Built with

JavaScript, HTML, CSS, WebRTC, Web Crypto, Origin Private File System, Service Worker, WebAssembly, ZXing, qrcode-generator, jsQR, pdf.js, PptxViewJS

---

## Video script (2:30)

Record the transfers for real. If you cut or speed up a clip, say so on screen. Before filming, open the page once on every device.

| Time | On screen | Voice |
|---|---|---|
| 0:00-0:16 | A laptop with a worksheet. Phones on a desk. No internet showing. | "A teacher has a worksheet on this laptop. The students have phones. The classroom has no internet. How does the file get across?" |
| 0:16-0:26 | Point from the laptop screen to the phones. | "Everyone here can already see one thing: the screen. Beam sends the file through it." |
| 0:26-0:40 | Airplane mode on the phones, Wi-Fi off on the laptop. Reload Beam. | "No internet, no Wi-Fi, no hotspot. I opened this page once earlier, and it still loads." |
| 0:40-1:10 | Laptop: Send, choose the worksheet, Show the code, Full screen. Phone: Receive. The bar fills and the file opens. | "I choose the file. The phone films the screen. This is `[size]`, and it took `[seconds]`." |
| 1:10-1:32 | `[Number]` phones film the same screen. One joins late. | "The screen does not know who is watching, so another phone is no extra work. This one joined late, and it still gets the file." |
| 1:32-1:52 | Cover a phone's camera for a moment, then uncover it. The bar keeps filling. | "A phone can't ask the screen to repeat a code. So after the first pass, every code is a mix of many blocks. Miss one, and a later one does the same job." |
| 1:52-2:10 | Mobile data off, hotspot on. A lesson video. Choose Hotspot or Wi-Fi. Two scans, the bar fills. | "A camera is too slow for a video. For that, one phone makes its own radio link and two codes connect the devices. Still no internet." |
| 2:10-2:20 | The start page. | "Sending files as QR codes is not a new idea. Beam aims it at one room with nothing else available." |
| 2:20-2:30 | Beam's name and the link. | "One screen, many phones, no internet. This is Beam." |

**Film only what works for you.** With one phone, replace the 1:10 row: show it joining late, and say "It is built for many phones at once. I have tested it with one so far." If the hotspot part does not work, drop the 1:52 row.

**If you have a board or a second laptop,** the 1:52 row can show it instead: "The board shows one code. My phone scans it, and the lesson is on the board. The file itself never leaves my phone." Film it only if it works on your devices.
