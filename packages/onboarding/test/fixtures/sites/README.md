# Site fixtures (step 07)

Hand-made home pages for the domain and rival checks, as step 07 section 5 asks for parked domains,
social-profile rivals and a rival typed with a path. Each is modelled on the shape of real responses
(a CRM vendor's home page, a country site that redirects to the main one, a registrar's parked page,
a domain marketplace's sale page, a web server's default page, a "coming soon" page, a bot challenge)
but uses fictional brands (Corvana, Halvora, Brindle, Quillmark) and no copied text.

`index.ts` lists each recorded response: the host asked for, the HTTP status, where redirects ended
and the body. The onboarding tests classify them as the page fetcher stores them; the worker's tests
serve the same bodies from a local server.

Responses of the real `brands.csv` domains are not recorded here: fetching them is left to the
founders' staging check (step 07 testing instruction 2).
