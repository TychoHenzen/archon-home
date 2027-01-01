<!-- archon:spec kind=design -->

## Request

> Make the quest book compact, organized and readable in the actual game, not merely geometrically non-crossing. The owner previously showed AE2 quests without all of their connections and a Blood Magic chapter with excessively long, irregular lines. Hiding prerequisites is acceptable only when a non-tangled graph is mathematically impossible with all real prerequisites visible. Reading direction and line angles are aesthetic preferences, never reasons to hide a link. Do not remove progression or hide links to improve a layout score.

## Goal

Make the affected quest chapters compact and easy to follow in the actual quest book while preserving every quest and real dependency. Hide only the minimum unavoidable local links, proved on the final graph after #66 lands.

## Examples

### E1: Quest progression stays intact

The player opens the generated quest book and finds the same quests, tasks, text, rewards, and prerequisites as before. The generated chapters match their source definitions.

Without this change, a layout edit could silently alter what the player must do or receive.

Source: "Do not remove progression or hide links to improve a layout score." (issue body)

### E2: Feasible prerequisites remain visible

The player opens the AE2 chapter and follows the 4k and 16k storage route through its Autocraft with GregTech hub. Every prerequisite that can be drawn without a crossing, icon overlap, or line under an icon is visible. On the final #66-integrated graph, a proof identifies and verifies the minimum hidden-edge set wherever all links cannot be drawn cleanly.

Without this change, real connections can remain hidden or a layout preference can be mistaken for proof that a link must be hidden.

Source: "Hiding prerequisites is acceptable only when a non-tangled graph is mathematically impossible with all real prerequisites visible." (issue body)

### E3: Cross-chapter roots remain discoverable

The player opens Steam or MV and can recognize groups whose only prerequisites are in other chapters. The quest book shows their true cross-chapter progression without invented links.

Without this change, legitimate side groups can look disconnected from their actual prerequisites.

Source: "The detached groups in Steam/MV are not caused by the hidden targets." (issue body)

### E4: Long connections and spacing improve

The player opens AE2, Steam, and MV and sees shorter, more consistently spaced connections and clearer grouping. Blood Magic remains compact, and EV's layout is more balanced.

Without this change, chapters can remain broad or irregular even when their lines do not cross.

Source: "Make the quest book compact, organized and readable in the actual game, not merely geometrically non-crossing." (issue body)

### E5: Direction and angles guide the whole layout

The player follows a chapter from its entry toward later quests. The layout generally reads in that direction, with axis-aligned lines preferred, 45-degree diagonals next, and other angles used when they improve the overall layout.

Without this change, arbitrary line angles and weak overall flow can make progression harder to follow.

Source: "axes/45-degree alignment and reading direction are soft preferences." (owner comment 8255732972)

### E6: Layout results are measured on the final graph

The player sees an organized chapter layout after #66's quest data is integrated. The recorded dimensions, line lengths, component sizes, and visible and hidden link counts describe that same final graph and compare it with the real baseline.

Without this change, measurements from an older graph can conceal regressions or overstate improvements.

Source: "This is baseline evidence only: recompute the full proof on the final #66-integrated graph" (owner comment 8255732972)

### E7: Appearance is checked in game

The player opens each of Steam, MV, AE2, EV, and Blood Magic at a consistent usable scale and sees the whole chapter with its icons. Any necessary hidden target can be hovered to reveal its lines, and the chapter looks compact and organized in before/after review.

Without this change, geometry checks alone can accept a layout that still looks stretched or unclear in the quest book.

Source: "The actual game using a fresh disposable test world" (issue body)

## Design decisions

1. **Hidden-link priority:** Prove the minimum hidden local edges on the final #66-integrated graph, then minimize hidden target count, then choose among tied layouts by actual visual quality. The owner's baseline proves 20/23 chapters planar and gives baseline minima of Steam 1, MV 7, and EV 4 hidden edges (12 total); these are evidence to recompute, not final acceptance values.
2. **Orientation:** Prefer axis-aligned edges, then 45-degree diagonals, then other angles as a soft weighted preference. Overall reading direction is also soft. None may cause an avoidable hidden link, crossing, overlap, line under an icon, or excessive edge length.
3. **Scope and dependency:** Keep the existing #66 dependency and integrate its final quest data. Preserve #77/#94 quest semantics and completed gameplay scope; do not reopen them.

## Acceptance criteria

- [ ] E1: Preserve every original quest ID, task, text, reward, and dependency; add no fabricated dependency or unrelated recipe change. Keep the generator deterministic and generated chapters current.
- [ ] E2: On the final #66-integrated graph, show zero visible crossings, icon overlaps, or routes under an icon; preserve prerequisite semantics and all local links in every planar chapter. For nonplanar chapters, hide only the mathematically unavoidable minimum under target-level hiding semantics, with a planarity/impossibility certificate and minimality check. Re-test prior hidden targets without a hard increasing-x constraint. An optimizer failure, arbitrary direction/angle constraint, or aesthetics alone is not proof. Do not disconnect a previously connected same-chapter component.
- [ ] E3: Organize legitimate cross-chapter-only roots and groups spatially and make their true cross-chapter prerequisites discoverable in the real quest UI. Preserve cross-chapter progression and add no fake link to force connectivity.
- [ ] E4: Aim to reduce longest visible edge by at least 30% from baseline in AE2 (16.22), Steam (28.26), and MV (19.17), with consistent readable spacing, fewer unnecessarily long lines, clearer grouping, and a compact organized appearance. If topology or necessary spacing makes a target impossible, show the measured tradeoff and evidence without weakening another constraint. Preserve Blood Magic's compactness and 3.02 longest edge; improve EV balance.
- [ ] E5: Favor axis-aligned edges within 10 degrees, then diagonals within 10 degrees of 45-degree multiples, then other angles, as a soft global preference balanced with length, spacing, and reading flow. Vertical, horizontal, diagonal, and occasional backward edges are valid. Never lengthen an edge excessively, introduce a geometry violation, or hide a link to satisfy this preference. Record before/after axis-aligned share, diagonal-preferred share, median deviation from preferred angles, and edge lengths; verify the appearance in game.
- [ ] E6: On the final #66-integrated graph, record before/after chapter dimensions, longest and median visible line lengths, component sizes, visible/hidden counts, and all strict geometry checks. Compare with the real baseline and account separately for new quests.
- [ ] E7: Use a fresh disposable test world without changing player saves. Capture centered normal full-chapter screenshots at a consistent usable scale for Steam, MV, AE2, EV, and Blood Magic, with entire roots and icons visible. Hover every mathematically necessary hidden target. Use no screenshot-only tricks. Review against the owner's original feedback and show clear before/after images for visual acceptance; geometry and unit tests alone do not prove this criterion.

## Out of scope

- Unrelated gameplay, player save changes, and reopening completed gameplay scope from #77 or #94.
