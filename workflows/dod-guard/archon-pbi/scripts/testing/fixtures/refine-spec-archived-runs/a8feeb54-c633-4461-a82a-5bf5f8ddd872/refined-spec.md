<!-- archon:spec kind=design -->

## Request

> ## Request
> 
> Make the quest book compact, organized and readable in the actual game, not merely geometrically non-crossing. The owner previously showed AE2 quests without all of their connections and a Blood Magic chapter with excessively long, irregular lines. Hiding prerequisites is acceptable only when a directed non-tangled graph is mathematically impossible. Do not remove progression or hide links to improve a layout score.
> 
> ## Current real-game evidence
> 
> The exact #94 head `2c6a35168f1a194c6407f83374e9a05a5018dd65`, merged as `ee9d3e082eb2fb21ff2ad2c5b7df7f0f35bbce51`, booted a fresh actual dedicated Forge server, then a real offline game client on a disposable copy. The client completed all eleven requested normal/hover captures and the recipe viewer loaded. Real screenshots are retained for the owner's private visual review.
> 
> | Chapter | Visible local links | Visible components | Width x height | Longest visible edge |
> |---|---:|---|---|---:|
> | Blood Magic | 18/18 | 15 | 10.25 x 3.00 | 3.02 |
> | AE2 | 32/32 | 27 | 37.00 x 15.00 | 16.22 |
> | Steam | 40/41 | 33 + 1 | 32.50 x 20.25 | 28.26 |
> | MV | 52/63 | 39 + 2 + 1 + 1 + 1 + 1 | 16.25 x 23.75 | 19.17 |
> | EV | 23/28 | 15 | 15.75 x 10.00 | 12.18 |
> 
> Lengths use chapter coordinate units, center to center. Blood Magic is the positive compact baseline. AE2's formerly disconnected yellow/green 4k/16k route is now visibly connected, but the Autocraft with GregTech hub still has long fan-outs (Crafting CPU 16.22, Teach the Network Patience 15.61, Big Table 13.31). Steam is a broad irregular perimeter: GregTech Tools -> Steam Power 28.26, Coke Oven -> Steam Forge Hammer 26.01, Steel -> Steam Forge Hammer 23.29. MV is a tall irregular triangle: MV Sensor -> Milestone 1 Complete 19.17, Aluminium -> MV Sensor 16.59. EV has better connectivity, but the hub -> Elite 7x7 Table edge is 12.18.
> 
> Normal versus hover screenshots verify all six intentional target exceptions: Steam Andesite Alloy; MV Power, MV Chemical Reactor, Pyrolyse Oven; EV Terrasteel for the EV Line and EV Emitters and Sensors. Existing #77 proof and tests cover unavoidable directed topology, not visual compactness. See #77 (merged), #94 (merged), and their visibility certificates.
> 
> The detached groups in Steam/MV are not caused by the hidden targets. Steam Macerator (`6EE834116B2BD019`) has only cross-chapter prerequisites/dependents. MV has the connected Ores for MV (`32F02DF7150F7504`) / Platinum (`037AF0878D881476`) pair, plus cross-chapter-only Sawn Motor Rod (`1BC1E03EE91EC2AD`), Electrolyzer (`3395914A9B6A76D6`), Deployed Circuit Board (`33F480236F96075D`), Haunted Silica (`5C0CB68E1F9B7459`). Group such legitimate side branches clearly and make their cross-chapter prerequisites discoverable, rather than inventing prerequisites just to draw lines. Existing MV hidden targets still connect to the main 39-node component.
> 
> ## Goal
> 
> Use a deterministic constrained compact/relaxing layout (or an equivalent demonstrably effective method) to reduce overlong connections, align progression and make spacing consistent while respecting true dependency and icon geometry. Focus on Steam and MV first, then AE2 and EV. Keep Blood Magic's compact positive baseline. Work from the final #66 AE2/EV integration rather than competing with its active branch.
> 
> ## Acceptance
> 
> - [ ] Every original quest ID, task, text, reward and dependency is preserved; no fabricated dependencies or unrelated recipe changes. The generator stays deterministic and generated chapters are current.
> - [ ] Every same-chapter prerequisite (including any hover-only link) progresses left to right with strict increasing x. Zero visible crossings, icon overlaps or routes under an icon. No additional hidden links; hide only the mathematical minimum demonstrably necessary, with an actual directed impossibility certificate for the final graph. Never hide links to pass compactness tests; do not disconnect a previously connected same-chapter component.
> - [ ] Legitimate cross-chapter-only roots/groups are spatially organized and their true prerequisites discoverable in the real quest UI. Keep existing cross-chapter progression, don't add fake links to force a connected component.
> - [ ] Aim to reduce the longest visible edge by at least 30% from the measured baseline in AE2 (16.22), Steam (28.26), and MV (19.17), with consistent readable spacing, fewer unnecessarily long lines, clearer grouping and compact organized appearance. If topology/necessary spacing makes a target impossible, show the measured tradeoff and evidence rather than weakening a constraint. Preserve Blood Magic's good 3.02 longest edge and compactness; improve EV balance.
> - [ ] Record before/after chapter dimensions, longest and median visible line lengths, component sizes, visible/hidden counts and all strict geometry checks on the final #66-integrated graph. Compare to the real baseline, account for any new quests separately.
> - [ ] Run the actual game using a fresh disposable test world (no player save changes). Obtain centered normal full-chapter screenshots at a usable consistent scale for Steam, MV, AE2, EV and Blood Magic; also hover every mathematically necessary hidden target. Entire roots/icons visible and no screenshot-only tricks. Review actual visual results against the owner's original feedback and show the owner clear before/after images for visual acceptance. Geometry/unit tests alone do not prove this complete.
> 
> ## Coordination
> 
> Blocked by #66 because it changes AE2/EV quest data. Preserve its progression and integrate against its protected result. #77 and #94 establish prior strict visibility proofs and gameplay acceptance; retain them and do not reopen their completed scope. No unrelated gameplay or user save changes.

## Goal

The quest book presents the Steam, MV, AE2, and EV progression in compact, readable layouts while preserving every quest and true dependency. Its connections remain mathematically valid and visible where possible, and legitimate cross-chapter branches remain understandable in the game.

## Examples

### E1: Compact chapter connections preserve visible progression

The player opens the Steam chapter and sees its quest icons arranged as a compact, organized progression with shorter, more regular connections than the current broad perimeter. The player opens MV, AE2, and EV and sees the same improvement, while Blood Magic remains compact with its longest visible connection no longer than the current 3.02 chapter units. The layout keeps every original dependency and never hides a connection to improve compactness.

Without this change, chapters can satisfy geometry checks while still showing long, irregular connections and an unorganized progression in the actual quest book.

Source: "Make the quest book compact, organized and readable in the actual game, not merely geometrically non-crossing." (issue body)

### E2: Strict geometry and only proven hidden links

The player follows each same-chapter prerequisite in Steam, MV, AE2, and EV and sees its dependent quest strictly to the right. No visible connections cross, run under an icon, or overlap another icon. Every prerequisite remains visible unless the final directed graph has a recorded mathematical impossibility proof, and the number of hidden links is the minimum that proof requires.

Without this change, a layout can hide progression or violate the stated forward-only, non-tangled presentation while appearing compact.

Source: "Hiding prerequisites is acceptable only when a directed non-tangled graph is mathematically impossible." (issue body)

### E3: Chapter branches and connection lengths are accounted for

The player opens Steam and MV and can visually distinguish their legitimate side groups from the main progression, while finding their actual cross-chapter prerequisites in the quest book. On the final graph, the longest visible connection is at least 30% shorter than the stated baseline in AE2 (16.22), Steam (28.26), and MV (19.17) wherever the topology and required spacing allow it; if a target cannot be reached without breaking a stricter constraint, the recorded measurements show that tradeoff. The layout also records chapter dimensions, median and longest visible connections, component sizes, visible and hidden counts, and geometry results, with new quests accounted for separately.

Without this change, side branches remain unclear and the layout's visual improvement cannot be compared against the measured baseline.

Source: "Legitimate cross-chapter-only roots/groups are spatially organized and their true prerequisites discoverable in the real quest UI." (issue body)

### E4: The real quest book confirms the layout

The player opens a fresh disposable test world and views centered, full-chapter screenshots of Steam, MV, AE2, EV, and Blood Magic at a consistent usable scale. Every root and icon is in frame. The player hovers every link that must remain hidden and can see its prerequisite connection; the screenshots show no framing trick that conceals layout problems. The owner can compare clear before-and-after images with the original feedback.

Without this change, geometry and unit checks can pass while the chapters remain difficult to read in the actual game.

Source: "Run the actual game using a fresh disposable test world (no player save changes)." (issue body)

## Design decisions

1. #66 dependency: keep this layout work based on the final AE2/EV integration, as the request specifies; the queue snapshot says #66 is the sole blocker and is next to build.

## Acceptance criteria

- [ ] E1: Steam, MV, AE2, and EV are compact and readable, with Blood Magic retaining its 3.02-unit longest visible edge baseline.
- [ ] E2: All same-chapter dependencies are strictly forward, visible geometry has no crossings, icon overlaps, or routes under icons, and only the mathematically minimum links are hidden with a final-graph impossibility certificate.
- [ ] E3: Genuine cross-chapter-only groups are organized and their real prerequisites are discoverable; record all requested before-and-after metrics and show evidence for any unattainable 30% edge target.
- [ ] E4: Fresh-world gameplay screenshots cover all five chapters and every mathematically necessary hidden target, with full icons and owner-reviewable before-and-after images.
- [ ] Keeps: Every original quest ID, task, text, reward, dependency, and cross-chapter progression remains; generation stays deterministic and generated chapters are current.
- [ ] Keeps: No fabricated dependencies, unrelated recipe changes, or player-save changes are introduced; previously connected same-chapter components remain connected.

## Out of scope

- Unrelated gameplay, recipe, quest-content, or player-save changes.
- Reopening the completed strict visibility and gameplay acceptance scope of #77 and #94.
