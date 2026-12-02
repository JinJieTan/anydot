# anydot.app landing page

The "关于" (about) page, served by nginx from `/var/www/anydot.app/about/` on the anydot.app server (the web app, `apps/web`, is the home page). Deploy by copying `index.html`, `logo-mark.svg`, `images/` and `videos/` there (all paths in the page are relative); no build step. Download buttons link to `github.com/JinJieTan/anydot/releases/latest/download/AnyDot-<platform>.<ext>`: the Release workflow uploads version-free copies of each installer, so nothing here changes per release — just publish the draft Release.
