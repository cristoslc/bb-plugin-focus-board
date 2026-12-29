# UAT report

_Generated 2026-12-29T01:23:50.811Z by `npm run uat`._

## board-views (v1920x1080-light)

Source: `tests/manual/uat-board-views.yaml` · theme light

| Step | Result | Detail |
| --- | --- | --- |
| The Attention (status) board groups cards by state and idle age | pass | ✓ text visible: "Unread"; ✓ unread order; ✓ working order; ✓ unread has 3 reorder slots |
| The Last activity board buckets every thread by age, newest lane left | pass | ✓ text visible: "Recent"; ✓ text visible: "Today"; ✓ text visible: "Earlier"; ✓ text visible: "A while ago"; ✓ recent order; ✓ today order |
| The Project view splits the board into one lane per project | pass | ✓ text visible: "API Gateway"; ✓ text visible: "Web App"; ✓ proj_api order |
| The Provider view splits the board into one lane per provider | pass | ✓ text visible: "Claude Code"; ✓ text visible: "Codex"; ✓ claude-code order |
| The Model view splits the board into one lane per provider and model | pass | ✓ text visible: "claude-sonnet-4-5"; ✓ text visible: "gpt-5.1-codex"; ✓ model:claude-code/claude-sonnet-4-5 order |
| The Machine view groups by the host name and has no machine-less lane | pass | ✓ text visible: "MacBook Pro"; ✓ text hidden: "No machine" |
| The Group view lanes by feature-group assignment with a No group bucket | pass | ✓ text visible: "chat-imagegent"; ✓ text visible: "No group"; ✓ grp_chat_imagegent order |
| The No grouping view renders a card grid with no lanes | pass | ✓ the grid holds at least 1 cards; ✓ the grid carries 0 lane containers; ✓ the grid carries 0 lane headers; ✓ text hidden: "Threads" |
| The Parent-thread view renders the family lanes (loose threads excluded) | pass | ✓ text visible: "Parent thread lane fixture"; ✓ text visible: "Child thread lane fixture" |
| The horizontal Attention board derives the same state and age lanes | pass | ✓ lane direction: horizontal; ✓ unread order; ✓ working order |
| The horizontal Last activity board keeps its age buckets and orders | pass | ✓ text visible: "Today"; ✓ text visible: "A while ago"; ✓ recent order; ✓ today order |
| The horizontal Project view splits the same project lanes | pass | ✓ text visible: "API Gateway"; ✓ proj_api order |
| The horizontal Provider view splits the same provider lanes | pass | ✓ claude-code order |
| The horizontal Model view splits the same provider-model lanes | pass | ✓ text visible: "claude-sonnet-4-5"; ✓ model:claude-code/claude-sonnet-4-5 order |
| The horizontal Machine view groups by the same host lane | pass | ✓ text visible: "MacBook Pro"; ✓ text hidden: "No machine" |
| The horizontal Group view keeps the assignment lanes and the No group bucket | pass | ✓ text visible: "No group"; ✓ grp_chat_imagegent order |
| The lane direction changes nothing in the grid — it has no lanes | pass | ✓ the grid holds at least 1 cards; ✓ the grid carries 0 lane containers; ✓ text hidden: "Threads" |
