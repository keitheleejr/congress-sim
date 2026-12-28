# Congress Sim

A semester-long simulation of the U.S. House for teaching legislative politics, built for
POLS 3210 (The American Legislative Process) at Valdosta State University.
Students hold up to 30 of 100 seats; rule-based bots fill the rest. The class starts under
1970s committee-government rules and can vote to change them as the semester goes on.

## Roster
Students fill role seats in a fixed order (Speaker, Majority Leader, chairs, ...). With 14
students the first 14 roles are played by people and the rest by bots. The instructor can
add, remove or move students at any time: a new student takes the next open role, and a
dropped student's seat goes to a bot without disturbing anyone else's join code.

## How it is built
- `src/engine/` the bot voting rule, chamber generator, Senate/President checks, reforms, midterm
- `src/game/` game rules: phases, bills, votes, capital, scoring, views, roll-call export
- `src/server/` the HTTP API and storage (Netlify Blobs in production, memory locally)
- `netlify/functions/api.mjs` the Netlify Function that serves `/api/*`
- `public/` the student, instructor and chamber-screen pages

## Run it locally
    npm install
    npm test
    INSTRUCTOR_KEY=test node scripts/dev.mjs   # http://localhost:8888

## Deploy
Connect the repo to Netlify, set the environment variable `INSTRUCTOR_KEY` to a long secret,
and add a subdomain. Game data lives in the site's Netlify Blobs store.
