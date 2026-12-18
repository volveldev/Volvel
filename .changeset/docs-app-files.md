---
"@volvel/sdk": minor
---

### For tenant developers

- **A docs app carries only pictures.** These are the types of picture:
  - `.png`, `.jpg` and `.jpeg`
  - `.gif`, `.webp` and `.avif`
  - `.svg`

  When a bundle gives a docs app another file, the upload is refused. The error names the app and the file. `volvel build` already puts only pictures in a docs app.
- **A picture of a docs app is served as its name says.** The type of the file comes from its extension, not from the bundle. The picture is served in a sandbox at each address. These are the console's address, the apps address and a hostname that you registered. A page of your documentation shows it as before.
