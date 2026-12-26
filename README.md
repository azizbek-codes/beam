<img src="icons/icon-192.png" width="96" alt="Beam's logo, a kite">

# Beam

**Send files from one device to another without internet.**

Beam is a web page. There is no app to download, no account, and nothing is uploaded.

Live: https://azizbek-codes.github.io/beam/

**Only one device at hand?** Press **See it work on this one device**. A worksheet crosses from a laptop to a phone on one page, through the real codes and the real reader. Cover the camera on the way: it still arrives.

## Three ways, all without internet

| | Camera | Hotspot or Wi-Fi | Someone carries it |
|---|---|---|---|
| For | a room, one screen, many phones | videos and big files | a person far away |
| How | one device shows moving codes, the others film them | two devices scan each other's code and connect directly | Beam makes a locked file that only your key opens |
| Needs | a screen and a camera, no network at all | one phone's hotspot, a shared Wi-Fi or a cable | someone going there |
| Size | up to 5 MB, best under 500 KB | free space on the receiver | free space on both |
| Who can read it | anyone who sees the screen, unless you lock it with a key | only the two devices | only someone with the key |

Nothing is compressed or converted. A 4K video arrives as the same 4K video, and Beam checks every byte.

## For a classroom

| | Show on a board | Collect from several people |
|---|---|---|
| What | a phone shows a PDF, JPG, PNG or PowerPoint (.pptx) on a big screen and turns the pages | many phones hand files in to one device |
| Scans | one: the phone scans the board | one each: everybody scans the same screen |
| Needs | the same Wi-Fi, or the board joins the phone's hotspot. No internet, no camera on the board | the same Wi-Fi or a hotspot. No internet |
| What stays behind | nothing: the board gets pictures of pages, never the file or its name | the files, until the page is left or Beam is opened again |

**Before the lesson:** open Beam on the board once with internet and bookmark it, join the phone's hotspot or the same Wi-Fi,
press **Board mode**, then **Start**. **In the lesson:** on the phone press **Show on a board**, choose the file, scan the code.
In **Only phones I have added** mode the board takes no other phone.

A short text can be sent instead of a file: **Send a text**. The page is in English, Uzbek and Russian.

## Use it

1. Open the link once on each device while online. After that the same address opens with no internet.
   **Install** or **Add to home screen** gives it an icon.
2. Sender: **Send**, choose the files, pick one of the three ways.
3. Receiver: **Receive**, and point the camera at the code. For a locked file: **Receive**, **Type a code** and enter the key, or **Open a locked file** if you saved it elsewhere.

**A hotspot is not internet.** It is a radio link that the phone makes itself, like an invisible cable to the device next to it.
Beam uses only that link: it needs no internet and uses no mobile data.
For speed, set it to 5 GHz in the phone's settings.

## How it works

### Camera

The link is one way, so the receiver cannot say "frame 17 was blurred". Beam is
built so no particular frame matters: after a first pass, every frame is the XOR
of a random half of the blocks. Any K independent frames give the file back
through Gaussian elimination over GF(2), and a CRC-32 confirms it.

Codes are read with ZXing compiled to WebAssembly. In a simulated camera picture with
grain, the earlier reader (jsQR) mostly failed and never read an 800-byte code; ZXing read
nearly all of them in 4 to 16 ms. That made larger codes, shown faster, possible.

### Hotspot or Wi-Fi

WebRTC can connect two browsers on a local network, but normally a server has to
pass the connection details between them. Beam packs those details (addresses,
keys, certificate fingerprint) into about 100 bytes and lets two QR codes do that
job. The channel is encrypted, and only the devices whose codes were scanned can open it.

- A browser connection slows down sharply whenever the radio drops a packet. Beam therefore opens
  eight connections and sends different pieces over each. The codes for the other seven travel
  over the first, so nobody scans again.
- Files travel in 1 MB pieces. The receiver writes them to the browser's private
  storage as they arrive, so a large file does not fill the memory.
- Both sides hash every piece with SHA-256 and compare the result. Nothing is
  compressed or converted.
- The receiver asks for each file from the point it already has. After a lost
  connection, or even a closed tab, two new scans carry on from there.
- There is no server, so transfers cannot get in each other's way. One sender can
  serve several receivers.

### One scan, no server

A board has no camera, so it cannot scan a reply. Normally a signalling server would bring the reply back. Beam does it on the local network instead:

- The board opens a WebRTC connection with 32 extra ports and puts its address, ports and key fingerprint in the code.
- The phone has to send back 56 bytes: its connection name, password and key fingerprint. It opens 32 ports of its own, and each of them
  greets 8 of the board's 32 ports. Which 8 is the message, 23 bits each. A checksum guards the whole.
- The board sees which ports were greeted in the browser's ordinary `getStats` report, reads the 56 bytes, and answers. From
  there it is a normal encrypted connection. The greetings are signed with a password that is only in the code.
- Two phones that scan at the same moment pick different marks, so one of them always gets in.

Pages are drawn on the phone by [pdf.js](https://github.com/mozilla/pdf.js) and [PptxViewJS](https://www.npmjs.com/package/pptxviewjs) and sent as JPEG pictures,
which the board checks before drawing. Slides can look a little different: tables and fonts vary, animations are not shown. PDF is exact.

If the link drops, the board hides the page and the phone reconnects by itself. After a minute the board forgets the phone.

### Someone carries it

No phone can reach another country by itself, so without internet something has to carry the file.
Beam encrypts the files and their names with AES-256-GCM. The encryption key is made from a random 16-letter key
(80 bits) through PBKDF2. Every 1 MB piece is numbered inside the encryption, so a changed, cut or
reordered file is refused. The sender tells the receiver the key separately, by phone or in one SMS, so it arrives where there is no internet.
The key cannot bring the file: an SMS holds 140 bytes, so 1 MB would take about 7,500 of them.
But the locked file may arrive days earlier: once it is kept in the receiver's Beam, they press **Receive**, **Type a code**, enter the key, and have the file, all offline.

It then works like the post. The sender may write who it is for ("Aziz, Samarqand"), which carriers can read.
A traveller receives the locked file, presses **Keep it**, and closes Beam. The file stays on their phone until
they pass it on, to the receiver or to the next traveller. It can also go on a USB stick. No step
needs internet. The idea is older than Beam: [DakNet](https://www.media.mit.edu/publications/daknet-rethinking-connectivity-in-developing-nations)
described in 2004, used buses and motorbikes to carry data to villages in India and Cambodia.

## Bluetooth, SHAREit and Beam

| | Bluetooth | SHAREit | Beam |
|---|---|---|---|
| To install | nothing | an app on both devices | nothing, a web page |
| iPhone to Android | no | yes, with the app | yes, in the browser. The author tried Beam on an iPhone and on Android phones |
| Speed for big files | about 0.2 MB/s | that of Wi-Fi | that of Wi-Fi, a little less than an app |
| Without any radio | no | no | yes, through the camera, small files |
| One sender, a whole room | no | a few devices | yes, through the camera |
| Someone far away, no internet | no | no | yes, if someone carries it |
| Account, ads | none | ads | none |

An app has real advantages too: it can switch the hotspot on by itself and carry on in the background.
A web page can do neither. Where both devices have AirDrop, or both have Quick Share, that is easier.

## Security

- **No account, e-mail, phone number or password.** Those protect data kept on a server. Beam has no server that keeps
  anything, so an account would add personal data to lose and would need internet.
- **Hotspot or Wi-Fi.** The connection is encrypted (DTLS). Each code carries the device's key fingerprint, and the
  sender accepts only the reply it scans. The receiver sees the list and must press Accept.
  Both screens show the same eight letters. If the codes were typed instead of scanned, the sender has to
  confirm those letters before anything is sent.
- **Camera.** Before the code appears, the sender picks who can open the file: **Anyone who can see this screen** or
  **Only people with the key**. The first is what a teacher wants for a class; the button then says **Show to everyone here**.
- **Page.** It loads no outside script, contacts no other site, does not run inside another page, never opens
  received files itself, and cleans the names of what arrives. The three QR libraries are byte for byte the published npm versions.

Checked on one computer:

- Every packet of a 20 MB transfer was recorded: the known text and the file name appeared 0 times. The same recorder found the text at once when it was sent over plain http.
- A second person who photographs the sender's code and answers it gets no connection and no file names.
- 20,000 altered connection codes, 40,000 nonsense messages and 20,000 altered pictures: nothing got in, nothing was given out.
- 300 locked files with one bit changed: all refused. So is a wrong key.

What remains:

- No outside expert has examined Beam.
- Someone on the same network who has seen the code could block a connection, though not read it.
- You trust the site that serves the page. Whoever took over the GitHub account could change Beam.
  On `github.io`, other pages of the same account share its browser storage; a domain of its own removes that.
- Received files wait unencrypted in the browser for a day. On a shared computer press **Remove it now** under the
  result, or **Remove them now** in Help. Locked files somebody chose to keep stay until they are removed.
- Beam checks that a file did not change on the way. It does not scan for viruses. Files whose names say they can run,
  such as `.exe`, `.apk` or `.xlsm`, carry a **Program** mark and a warning before Accept and before Save. Beam goes by
  the name only and does not look inside a .zip. Saving such a file asks once more.
- In **The first phone that scans the code** mode, anyone in the room can take a free board. Its **Stop** button ends that.
- **Why there is no virus scanner:** a page cannot use the one in the system, and one inside the page would need a large signature list
  that is out of date without internet. It would promise more than it could do. The system's own scanner sees a file when it is saved.

## How many people, and what it costs

A transfer never touches a server, so ten thousand people sending at once do not slow each other down. Only
the first visit needs the host: about 0.8 MB per person, and about 2 MB more for the part that opens PDFs and slides. Ten thousand new visitors are about 28 GB.

- [GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits), used now, is free, with a soft limit of 100 GB a month and not meant for a commercial service. That is roughly 35,000 new visitors a month.
- [Cloudflare Pages](https://developers.cloudflare.com/pages/platform/limits/) does not charge for or limit requests to static files. Beam runs there unchanged, and `_headers` adds protection that GitHub Pages cannot.
- A domain of its own costs about 10 to 15 dollars a year.

This is a calculation, not a test with ten thousand people. Tested: five pairs at once on one computer, with no request to the site while files moved.

## 10 GB in 5 minutes

It needs 33 MB/s (267 Mbit/s) the whole time, and 20 GB free on the receiver.

| Link | 10 GB would take |
|---|---|
| Good 5 GHz hotspot, close together, 33 MB/s | 5 minutes, at best |
| Usual 5 GHz, 15 to 25 MB/s | 7 to 11 minutes |
| 2.4 GHz, 3 to 6 MB/s | 28 to 55 minutes |
| Gigabit cable between two computers, up to 110 MB/s | Beam itself is then the limit |

The times are calculated. What was measured: 10 GB between two browsers on **one computer**, joined by a virtual
cable, took 3 min 14 s with nothing else running, and 4 min 45 s with other tests running beside it. Both copies were
identical, and the receiving page used under 70 MB of script memory. So Beam itself is fast enough for the goal.
Whether two real phones are has not been tested: their radio, heat and storage decide.

## Tested

The camera path, in Chromium, with a simulated camera that adds blur, grain, tilt and shake:

| Setting | File | Result |
|---|---|---|
| Steady | 30 KB | 2.0 KB/s |
| Normal | 30 KB | 5.5 KB/s |
| Fast | 30 KB | 11 KB/s |
| Fast | 400 KB | 28 s, 14 KB/s |
| Normal | 1 MB | 171 s, picture without grain |
| Normal | 5 MB | 14 min 18 s, picture without grain |
| Fast | 1 MB | 71 s, picture without grain |
| Fastest | 150 KB | 15 to 22 KB/s, 7 with the browser slowed to a quarter |

A recording of one screen was filmed by 2, 10 and 30 receivers, five at a time, each starting at a moment of its own (12 KB):
all files identical, the slowest after 5.3 s.
Two receivers also filmed one screen with the network link between the browsers switched off.
With the browser slowed to a quarter of its speed, to stand in for a weaker phone, the same
30 KB file crossed at 1.1, 2.1 and 3.3 KB/s. Expect a real phone to be slower than the table.

`npm test` runs 58 tests with nothing to install. `npm run test:browser` drives the
real pages in Chromium (needs Playwright); every QR code is really drawn, filmed
from a canvas and read.

The hotspot path on a bad radio link. This is a simulation on one Linux computer that drops and delays
packets, with a random file:

| Link | One connection (before) | Eight connections (now) |
|---|---|---|
| 8 MB/s, 20 ms each way, 1% lost | 0.34 MB/s | 2.2 to 2.5 MB/s, once 1.4 |
| 15 MB/s, 10 ms each way, 0.5% lost | 0.9 MB/s | 7 MB/s |
| 40 MB/s, 1 ms, none lost | 21 MB/s | 31 MB/s |

The hotspot path on a clean link. The 32 s and 3.6 s results and the cable cuts were measured with one connection:

| Checked in Chromium on one Linux computer | Result |
|---|---|
| 10 GB file, two browsers in separate network namespaces, eight connections | 194 s, 51 MB/s, and 285 s with the computer busy; SHA-256 identical |
| 1 GB file, two browsers in separate network namespaces joined by one virtual cable, no internet | 32 s, 31 MB/s, SHA-256 identical |
| 100 MB video, same setup, site switched off and browsers told they are offline | 3.6 s, identical; 23.5 s with the link limited to 5 MB/s |
| 200 MB over the same link limited to 20 MB/s | 18 MB/s |
| Cable cut for 4 s | carried on by itself |
| Cable cut for good at 41% | noticed after 15 s, resumed after two scans, identical |
| Receiving tab closed part-way | resumed from what was stored |
| Connections dying one by one, or one much slower than the rest | identical |
| 5 pairs at once; 1 sender with 3 receivers | all identical |
| 11 file types, names in Cyrillic and Japanese, an empty file, a folder of 302 files | names and bytes identical |
| Site switched off after the first visit | pages open, files move |
| 600 MB locked, passed through a third device, opened with the key | identical; a wrong key is refused |
| Receiver without enough room | told before the start and again if it runs out; after freeing room the same file finished |
| A new version of Beam arrives during a transfer | no page reloaded, the file identical |
| 60 MB locked, kept by a carrier who closed Beam, then passed on | identical |
| Four people scan one sender's code at once | the one whose reply is scanned connects, 5 of 5 |

Board mode and collecting files. **All of this is simulation**, in Chromium on one Linux computer:

| Checked | Result |
|---|---|
| From the code in front of the camera to the page on the board, 10 runs | 1.3 s, slowest 1.4 s |
| A 93 MB .pptx, 20 slides with a large photo each | first slide 2.7 s after choosing the file, 14 s with the processor slowed to a quarter; the next slides 0.1 s |
| PDF, JPG, PNG, PPTX; turning pages, zoom, hide, another file | works with one scan; the board's camera was never asked for |
| Network cut for 38 s | page hidden after 6 s, back by itself 1 s after the network returned |
| A second phone, an old code, a phone that was not added | not let in |
| Site switched off after the first visit | board mode, PDF and slides still work |
| 2 phones scan at the same moment | both in after 2.7 s |
| 10 phones at the same moment | half in after 5 s, all after 9 s |
| 30 phones within 12 s | half in after 1.2 s each, the slowest after 8 s |
| Handed-in files with the same name | kept apart in one .zip, a folder per person |

On real devices:

- An Android phone in airplane mode filmed a screen and was reading a file of about 195 KB at 4.6 KB/s
  when it was photographed, at 81%.
- An earlier version took a 3.1 KB file from a MacBook in 4 s, and again with the internet off on both.
- With one connection, 200 MB between two devices took about 10 minutes. That is why there are now eight.
- With the current version, a MacBook sent a 157 MB video to a phone in about 10 s, timed by hand.
- The team tried the current version on many phones and laptops: iPhones, Android phones, MacBooks and laptops of other makes. It worked on all of them.
- Other people have tried it on their own devices too.

On one MacBook (M1), between two separate Chrome windows on the live site: 1 GB took 22 s and 12 GB took 3 min 54 s (51 MB/s).
Beam compared the hashes and both copies were identical.

Between browsers, on the same Linux computer, each browser in its own network with no internet:

| From, to | Hotspot or Wi-Fi path | Camera, 30 KB |
|---|---|---|
| Chromium, Firefox 162 | 100 MB, identical | 5 s, identical |
| Firefox 162, Chromium | 100 MB, identical; 12 repeats of 20 MB, all identical | 5 s, identical |
| Firefox 162, Firefox 162 | 60 MB, identical | not run |
| Receiving in WebKitGTK 2.52, the engine family Safari uses | not possible, this build has no WebRTC | 6 s, identical |
| Two computers on one cable, no router (self-assigned addresses) | 100 MB in Chromium, identical. Firefox does not offer such an address, so use Chrome or Edge | |

Opening with the site gone was checked in all three engines, in Chromium and Firefox after closing
and restarting the browser.

The speeds in the tables are one computer's, not a phone's.

## Limits

- Big files need a local network. Through a camera, 1 GB would take most of a day even at the full Fast speed.
- Beam cannot send anything over a distance by itself. For someone far away, a person has to carry the locked file. There is no online mode, on purpose: every way of sending works without internet.
- A lost key cannot be recovered. Beam does not keep it.
- Most Android phones can turn on a hotspot without a mobile signal; an iPhone usually cannot, so the Android phone should make it.
- Guest, school and office Wi-Fi often blocks devices from talking to each other. Use a hotspot there.
- Over Wi-Fi, 1 GB in one minute needs about 17 MB/s (133 Mbit/s) of real throughput. Good 5 GHz
  Wi-Fi can do that; 2.4 GHz usually cannot.
- The receiver needs about twice the file's size free: one copy while it arrives, one when saved. A locked file needs three times. From 100 MB on, Beam says how much before sending.
- One .zip holds up to 4 GB. Above that, files are saved one by one; the list has all of them and a search by name.
- The hotspot way needs a camera on both devices, since each scans the other's code, or the codes copied as text.
- A device that has never opened Beam online cannot open it offline. Private windows, clearing browsing
  data, and links opened inside a chat app do not keep it. Safari may drop it after a week without use
  unless it has a Home Screen or Dock icon.
- Keep both screens on. Phones pause pages in the background.
- Empty folders are not sent.

## Run it

```
python3 -m http.server 8000     # then open http://localhost:8000
npm test
```

`localhost` only works on the same computer. Phones open the camera only on https, so
test across devices on the live link. Hosting is any static host with https; raise
`CACHE` in `sw.js` with every change so installed copies update.

| File | Job |
|---|---|
| `app.js` | the pages |
| `link.js` | connection codes and WebRTC |
| `transfer.js` | file protocol, hashing, resume |
| `store.js`, `store-worker.js` | writing to disk while receiving |
| `screen.js`, `fountain.js` | the camera path |
| `seal.js`, `letters.js` | locked files and their keys |
| `knock.js` | connecting with one scan |
| `board.js`, `present.js`, `pages.js` | the board, the phone that controls it, drawing pages |
| `collect.js` | many people hand files in |
| `lang.js`, `lang/` | the three languages |
| `scanner.js`, `zip.js` | camera, saving many files at once |
| `try.js` | both parts on one device |

## Earlier work

None of this is a new idea. PairDrop and Snapdrop send files between browsers with a
signalling server, and others have passed WebRTC details by QR code.
[txqr](https://github.com/divan/txqr), [libcimbar](https://github.com/sz3/libcimbar) and
[Decimen](https://github.com/bashalarmistalt/decimen-optical-transfer) send files as
animated codes. No code was taken from them. Encrypting a file so that others can carry it is older still. Beam puts all of it in one page that needs
no server and no internet.

## Built with

- [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) (MIT) draws the QR codes
- [pdf.js](https://github.com/mozilla/pdf.js) (Apache 2.0) draws PDF pages
- [PptxViewJS](https://www.npmjs.com/package/pptxviewjs) (MIT) draws slides, with [JSZip](https://github.com/Stuk/jszip) (MIT) and [Chart.js](https://github.com/chartjs/Chart.js) (MIT)
- [zxing-wasm](https://github.com/Sec-ant/zxing-wasm) (MIT) and [zxing-cpp](https://github.com/zxing-cpp/zxing-cpp) (Apache 2.0) read them
- [jsQR](https://github.com/cozmo/jsQR) (Apache 2.0) reads them where WebAssembly cannot load
- [Onest](https://github.com/simpals/onest) (SIL OFL 1.1) is the typeface

The code, tests and this README were written with Claude.
