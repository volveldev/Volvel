---
"@volvel/sdk": minor
---

### For tenant developers

- **Other computers on your network can no longer reach `volvel dev`.** It listens on `127.0.0.1`
  and `::1`. The widget preview of `volvel dev --widgets` does the same. To open your app on another
  device, such as a phone, deploy the app.
- **`volvel dev` answers only requests for this computer, from its own pages.** It answers a request
  for `localhost`, `127.0.0.1` or `[::1]` at its port. It refuses a request for another host name,
  and a request that a page of another site sends. Open the app at the address that `volvel dev`
  shows.
- **`volvel dev` sends your token only to your instance.** It makes each call from the path and the
  query of the request. A request whose path names another address gets an error.
- **The pages of an app now call the API with a token of their own.** In `volvel dev`, the pages of
  an interface or of an app made of files get a token for this run. A deployed page of an app made
  of files also has its own token. For a call with this token, `volvel dev` sends your token to the
  instance, and for a call without it, it sends no token.
- **In your own `fetch` call, send the `Authorization` header that `appAuthorization()` gives.** The
  helpers of `@volvel/app` already send the token.
- **In `volvel dev`, a picture beside the docs pages is served as the instance serves it.** Its type
  comes from its file name, and a script in it does not run.
