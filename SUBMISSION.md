# Beam: GenHacks 2026

**Live demo:** https://azizbek-codes.github.io/beam/  
**Video:** https://youtu.be/Z6AgSciuI5k

## What if the internet just disappeared?

Monday, ten to nine. A teacher has today's lesson on a laptop. Thirty students have thirty phones. There is no internet.

Send a link? No signal. Email it? No signal. A cable, for thirty phones?

It is one file, and it only has to cross one room. Everyone in that room can already see one thing: **the screen**. So Beam sends the file through it.

## Try it in ten seconds, on one device

Open the [live demo](https://azizbek-codes.github.io/beam/) and press **See it work on this one device**. A worksheet crosses from a laptop to a phone on one page, through the real codes and the real reader. It takes about 8 seconds.

Now press **Cover the camera** while it runs. Two seconds of codes are lost. The worksheet still arrives, identical to the original.

## Why it matters

**About 2 billion people are still offline** ([ITU, 2026](https://www.itu.int/en/mediacentre/Pages/PR-2026-11-03-Facts-and-Figures.aspx)). Only **40% of the world's primary schools** are connected to the internet ([UNESCO, 2023](https://gem-report-2023.unesco.org/technology-in-education/)). Beam does not wait for the network to arrive. It works with what is already in the room.

- **A teacher** gives today's lesson to the whole class from one screen.
- **A student** gets it without spending any mobile data.
- **When the network goes down**, one screen can still pass on a map, a form or instructions to everyone who can see it.
- **A family in a village with no signal** gets the photos in full quality, locked, carried by someone who is going there.

## What it does

Beam moves files between devices with no internet, no account and nothing to install. It is one web page. Open it once while online, and from then on it opens offline.

**1. Through the screen.** The laptop turns a file into moving codes. Phones film the screen and rebuild the file. No Wi-Fi, no Bluetooth, no network at all. One screen can serve a whole room, because the screen does not know or care how many phones are watching. Cover the camera, look away, arrive late: it still finishes.

**2. Straight across, for big files.** One phone turns on its hotspot, the other device joins it, two codes are scanned, and the file goes directly from one to the other. Beam sets no size limit. If the connection drops, it continues from where it stopped.

> **"But a hotspot needs internet, right?" No.** People often mix up two different things. One is the *radio link* between two devices that are next to each other. The other is the *internet* that may or may not come through it. Beam uses only the first. Think of the hotspot as **an invisible cable**: the phone makes its own small network, the other device joins it, and the file goes through. No 5G, no mobile data, not one megabyte spent. A Wi-Fi router with no internet behind it works just as well.

**3. By hand, for someone far away.** Lock a file and give it to anyone going that way. They can carry it, but they cannot open it. The key fits in one SMS.

**For a classroom, two more things:**

- **Board mode.** Scan one code and your PDF, picture or slides appear on the board. Turn the pages from your phone. When you finish, nothing stays behind: the board only ever received pictures of the pages.
- **Collect.** The class scans one code and everybody hands their work in to one device.

And through all of it:

- **Quality is never touched.** Nothing is compressed or converted. 4K goes in, 4K comes out, and every byte is checked.
- **Any file type**, many files at once, or a whole folder.
- **Zero** servers in between, zero accounts, zero apps, zero mobile data.
- English, Uzbek and Russian.

## The part we are most proud of: 32 doors

A board usually has no camera. So how can a phone connect to it with one scan, when there is no server to introduce them?

The board's code tells the phone where the board is. But the board knows nothing about the phone, and has no way to scan a reply. So the board opens 32 doors, which are ordinary WebRTC ports, and listens. The phone knocks on a chosen set of them, again and again, and **the pattern of knocks spells out who it is**: its address card and the fingerprint of its key. The board reads the knocks, answers, and an encrypted connection opens. In our tests the page was on the board about 1.3 seconds after the scan.

## How it works

- **Losing codes does not matter.** The file is cut into blocks. After a first pass, every code is a mix (XOR) of a random half of them. The phone treats each code as an equation and solves the system, so any new code can replace a missed one.
- **Two codes replace a server.** The details that a WebRTC server normally passes along are packed into about 100 bytes.
- **Eight connections at once**, because a single one slows down sharply when the radio drops packets.
- **Real checks.** SHA-256 on every piece of a direct transfer, a CRC-32 on camera files, AES-256-GCM on locked ones.

It is plain HTML, CSS and JavaScript on a static host. No server ever handles your files, so there is nothing in the middle that could leak them.

**AI use:** the code, tests and documentation were written with Claude (Claude Code), an AI assistant. In the demo video, the live-action shots are AI-generated (Veo), and the voice, music and sound effects are by ElevenLabs.

## Challenges

- **Reading was painfully slow.** The first phone test ran at about 1 KB a second. With a little camera grain the QR reader mostly failed. Replacing it with ZXing in WebAssembly made larger, faster codes possible.
- **Big files crawled.** In a real test, 200 MB took about 10 minutes. On a simulated bad radio link, eight connections carried about seven times as much as one.
- **Larger files never finished.** The random generator was linear over GF(2), the same arithmetic the solver uses, so later codes brought nothing new. Changing the generator fixed it.
- **The key looked like a download code.** In a test, the receiver typed only the key and waited for a file. The page now names both things the receiver needs.

## The numbers

Measured between browsers on one computer, with a simulated camera:

- **12 GB in 3 minutes 54 seconds**, sent directly on the live site, and the copy is identical. At that speed 20 GB would take about six and a half minutes. Over a 100 Mbit/s internet line, uploading and then downloading 20 GB would take about 53 minutes. Both of these are calculations.
- The 10 GB race in the video is an earlier measurement: 306 seconds.
- **30 receivers, one screen:** a 12 KB file reached all of them whole, the slowest in 5.3 seconds.
- **1 MB through the camera:** 71 seconds on Fast, 171 on Normal. **5 MB:** 14 minutes.
- **Beam was updated while a file was moving**, and the file was not damaged.
- **A 60 MB locked file** went through a third device and opened with the right key only.

On real devices:

- A MacBook sent a **157 MB video to a phone in about 10 seconds**, timed by hand.
- **It was tried on many phones and laptops**: iPhones, Android phones, MacBooks and laptops of other makes. It worked on all of them.
- Other people have tried it on their own devices too.
- An earlier version sent a file from a MacBook screen to an Android phone's camera with the internet off on both.

And then we tried to break it:

- **20,000 altered connection codes and 20,000 altered pictures:** none of them got through as real.
- **40,000 nonsense messages and requests:** nothing was given out, nothing was damaged, Beam kept running.
- **300 locked files with something changed inside:** every single one was refused.
- **Five pairs sending at the same time:** nothing got mixed up.
- **A folder of 302 files in one go:** all there, with the right names and structure.
- **A connection cut in the middle:** 100 MB was still there, and the transfer carried on from that point.

## What we learned

The best way around a missing network was not a cleverer network. It was noticing what people in the room already share: a screen, a camera, a hotspot, or someone who is going the same way.

## Good to know

- The camera way is for files up to 5 MB. For bigger ones, use a hotspot or shared Wi-Fi, which need no internet either. The speed there depends on the radio of the phones.
- Open the page once while online. After that it needs no internet.

Sending files as animated QR codes is not a new idea: txqr, libcimbar and Decimen did it before, and PairDrop and Snapdrop connect browsers with the help of a server. No code was taken from them. Beam also uses these open-source parts: zxing-wasm, qrcode-generator, PptxViewJS, JSZip and Chart.js (MIT), zxing-cpp, jsQR and pdf.js (Apache 2.0), and the Onest typeface (SIL OFL 1.1).

## Team

- **Azizbek Ahmadaliyev:** the idea, building Beam with Claude, the video and this page.
- **Farrukh:** testing Beam on phones and laptops.

## What's next

One real classroom, with a real board and thirty real phones.

The internet connects the world. Beam works when it can't.
