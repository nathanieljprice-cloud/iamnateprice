# Nate Price: Founder HQ prototype

Static multi-page site for iamnateprice.com (hybrid: Squarespace domain + custom host).

## Local
```bash
python3 -m http.server 8765
```
Open http://127.0.0.1:8765/

## Deploy (Vercel)
From this folder:
```bash
npx vercel --yes
```
Then attach custom domain `iamnateprice.com` after Nate points Squarespace DNS.

## Pages
- `index.html`: locked motion hero
- `about.html`: Navy / Maine / EnkiLabs
- `work.html`: Vektkey, Tallyback, Gambit
- `contact.html`: contact form posts to the Vercel `/api/contact` function (Resend) + mailto + LinkedIn

## Contact API
GitHub Pages cannot run serverless functions, so the live form on `https://iamnateprice.com` posts to `https://iamnateprice-hq.vercel.app/api/contact`. Preview hosts on `*.vercel.app` post to their own `/api/contact`.

Required Vercel env var on project `iamnateprice-hq` (Production and Preview):
- `RESEND_API_KEY`

Optional overrides:
- `CONTACT_FROM_EMAIL` (default `iamnateprice.com <contact@enkilabs.io>`)
- `CONTACT_TO_EMAIL` (default `nathaniel.j.price@gmail.com`)

Local handler tests:
```bash
node --test tests/contact.test.js
```
