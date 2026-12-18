---
"@volvel/sdk": minor
---

### For tenant developers

- **`volvel dev` answers only this computer and its own pages.** The server listens on `127.0.0.1` and `::1`, so other computers on your network do not reach it. The widget preview of `volvel dev --widgets` does the same. It answers a request for `localhost`, `127.0.0.1` or `[::1]` at its port. It refuses a request for another host name. It also refuses a request that a page of another site sends. Open the app at the address that `volvel dev` shows. To open it on another device, such as a phone, deploy the app.
- **`volvel dev` sends calls with your token only to your instance.** The server makes each call from the path and the query of the request. A request whose path names another address gets an error.
- **In `volvel dev`, a page of an interface or of an app made of files calls the API with its own token.** A deployed page of an app made of files does the same. The server puts a token for this run in the context of the page. For a call with this token, the server sends your token to the instance. For a call without it, the server sends no token. The helpers of `@volvel/app` send the token. In your own `fetch` call, send the `Authorization` header that `appAuthorization()` gives.
- **In `volvel dev`, a picture beside the docs pages is served as the instance serves it.** Its type comes from its file name, and a script in it does not run.
