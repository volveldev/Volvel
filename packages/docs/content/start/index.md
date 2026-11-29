---
title: Start here
icon: compass
description: The ideas the rest of the help uses.
pages:
  - tutorials
  - how-to
  - reference
  - explanation
---

Read [the concepts](explanation/concepts) first. They are few, and every screen is made of them.

## First, an instance

Everything here happens on an instance of Volvel that is running, in a browser signed in to it. If someone runs one for you, ask them for its address and an account, and go on below. If not, start one on your own machine:

1. Get the repository: it is `volveldev/volvel` on GitHub. Clone it, or download it, and work from its root folder.
2. [Install an instance with Compose](../self-host/how-to/running/install-with-compose). It needs Docker, and ends with you signed in as its first operator. Keep `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_PASSWORD` until step 3 has run: the setup signs in with them.
3. For the tutorials, [set up the Fernhill example](how-to/example/set-up-the-fernhill-example) on it. It needs Node 24 and pnpm, and takes about a minute.

Then [the tutorials](tutorials) each build something on Fernhill, from start to a result you can see.

## Once you are in

- [Sign in to the console](how-to/basics/sign-in), and [find anything and jump to it](how-to/basics/find-and-jump) once you are in.
- [Finding your way](reference/basics/finding-your-way) names every part of the frame around each screen.
- [Your tenants](../console/reference/screens/home/tenants) is the list at the root address. When you open the console again it takes you back to the last workspace overview or tenant you were in, and the list stays one click away.
- [Your account](../console/reference/screens/account/account) holds your API keys, your name, your password and your sessions. It has no page of preferences: your settings follow you without one.
