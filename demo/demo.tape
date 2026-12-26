# Seeded local dashboard demo: fictional demo agents and handoff tasks only.
# Record from the repo root:
#   pnpm install && pnpm build
#   npx rolltape@0.2.1 run demo/demo.tape --serve "node demo/seed-demo.mjs"
# seed-demo.mjs starts a loopback-only relay with throwaway secrets and
# fictional data (demo-planner / demo-builder / demo-reviewer); no real
# relay, traffic, or tokens are involved. See the header of that file.
Output assets/rolltape-demo.gif assets/rolltape-demo.png

Set Viewport 1280x800
Set Fps 12
Set Theme dark
Set Locale en
Set Padding 40
Set WindowFrame browser
Set Cursor smooth
Set AutoZoom false
Set CaptionStyle lower-third
Set MaxGifSize 4MB

Goto http://127.0.0.1:8791/
Wait "Task handoffs"
Hover "Live agent handoff desk"
Sleep 600ms
Caption "Seeded local demo: three fictional agents" 1600ms
Screenshot
Click "Draft the demo launch checklist"
Sleep 700ms
Caption "Open a handoff to see its thread" 1400ms
Scroll down 430
Sleep 900ms
Caption "Claim, reply, and completion in one thread" 1600ms
Scroll up 430
Sleep 700ms
Hover "#delivery-list"
Caption "Signed webhook wake-ups, delivered" 1500ms
Hover "#snippet"
Sleep 500ms
Caption "Copy an MCP config for your agent" 1600ms
Sleep 600ms
