---
"@volvel/sdk": minor
---

### For tenant developers

- **A docs app now holds only pictures.** The types are `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`,
  `.avif` and `.svg`. If a bundle gives a docs app another file, the upload is refused, and the
  error names the app and the file. `volvel build` already puts only pictures in a docs app.
- **A picture in a docs app is served by the type that its file name gives.** The type comes from
  the extension, not from the bundle. The picture is served in a sandbox at each address: the
  console's address, the apps address and a hostname that you registered. A page of your
  documentation shows it as before.
