# EduTrack
Teacher attendance management for schools. Plain HTML, CSS and JavaScript — no build step, no dependencies.

## Run locally
    cd edutrack
    python3 -m http.server 8000     # then open http://localhost:8000
(or `npx serve .`, or the VS Code "Live Server" extension). Opening `index.html` directly also works for this milestone.

## Structure
    index.html        Landing page
    css/base.css      Design tokens, reset, typography, utilities
    css/components.css  Logo, buttons, header/nav, footer (shared)
    css/landing.css   Landing-page-only sections
    css/pages.css     Placeholder pages
    js/main.js        Landing-page behaviour
    pages/            login / register (placeholders until Milestone 2)
    assets/           favicon and static files

## Milestones
1. Project structure + landing page  ✅
2. Teacher registration & authentication (Firebase Auth)
3. Teacher dashboard + check-in/out
4. GPS verification + late detection
5. History, admin dashboard, reports, reminders, offline support
