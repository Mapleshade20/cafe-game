# AGENTS.md

Design source: `动物园咖啡店投掷厨房GDD(MVP).html`. All in-game text is English.

- `src/sim/` is the game simulation: Matter.js, no Phaser and no DOM. Movement defaults live in `sim/feel.json`; consumers use the mutable objects in `sim/config.ts`. Recipes and menus live in `sim/recipes.ts`.
- `src/view/` is the Phaser 4 presentation, in pixel art. Colors are in `view/theme.ts`, and the procedural textures in `view/art.ts`.
- Asset licenses are listed in `public/assets/CREDITS.md`. ZabbyShelter's drink sprites must not be modified or recolored.

## Constraints that are easy to get wrong

- **Matter.js 0.20 velocity units.** The engine runs 2 substeps per 1/60 s tick, so raw `body.velocity` is per-substep. Always use `Body.getVelocity / getSpeed / setVelocity / setSpeed`, which are normalized to the 1/60 s base delta. Food speeds use this base delta; animals and hooks use px/s, aim uses rad/s.
- **An item is a rigid body only while it is on the field.** In a hand, on a hook or inside the blender, `item.body === null` and it is not in `ItemField.list`. Move items between states only through `ItemField.add/remove`.
- **Never add or remove bodies inside `collisionStart`.** `Game.onContact` pushes body-removing work (blender intake, serving) to `deferred`, which runs after each `Engine.update` substep. Always re-check `item.body` inside deferred jobs, because the same item can trigger two contacts in one step.
- **Obstacle geometry:** placement, Matter bodies and pixel art share the rotated, centered convex `obstacleHull`. Hook tests use live body vertices; aim sweeps a circle against hull faces and corners. Bodies slide but keep their generated orientation (`inertia: Infinity`), so cached local raycast faces only need translation.
- **The aim preview models the physics analytically.** Reach is `speed / ITEM.frictionAir`, scaled by `ITEM.restitution` at each bounce. Walls have restitution 0 because Matter uses the larger of the two bodies' values, which leaves the item's own restitution in charge. If you change damping, restitution or the collision setup, the "aim preview predicts where…" tests must stay green.
- **Read tunables when you use them; don't cache them at module load.** The ` tuning panel (`tuning.ts`) edits the config objects in place, and `applyFoamTuning` pushes foam mass and damping onto live bodies.
- **Collision filtering:** the invisible walls around the order area and the staff slots use category `foamOnlyWall` and collide only with foam. Items, the hook and the aim line ignore them.
- **Animals are not physics bodies.** The order area has no collision for items. `Customers.update` steers each animal every tick. A dish whose center is inside `QUEUE.rect` is claimed by the nearest queued animal that ordered exactly that dish, and it is served when that animal gets within `pickupRadius`. If the claimed dish leaves the area or the world (hooked, knocked out), the animal goes back to `queue`. Each dish is claimed by at most one animal.
- **The blender intake is a sensor ring around a solid circle**, so items can enter from any side. Ejected items must spawn outside that ring, or they get sucked straight back in.
- **The simulation never draws or plays sound.** `Game.tick` pushes one-shot `GameEvent`s (`sim/events.ts`), and `PlayScene` drains them every frame to trigger effects and audio. Persistent state, such as positions and blender contents, is read directly from the sim. New feedback should become a new event, and must not call view code from the sim. Vitest runs the real `Game` in Node, so nothing under `sim/` may import Phaser or touch the DOM.
- **The view runs the sim at a fixed 60 Hz.** It interpolates between the last two ticks (`PlayScene.capture`) and freezes ticks during hit-stop. Rendering at the display rate without interpolation judders on 120 Hz screens.
- **Pixel grid:** the world is 1280×720 screen px, and every art pixel is `ART` = 2 screen px. Show textures with `artImage`/`setScale(ART)`. Snap positions with `snap()`. Draw runtime lines and arcs with `pixelLine`/`pixelArc`, never with thin vector strokes. Only integer multiples of `ART` keep the pixels crisp. `main.ts` snaps the canvas zoom so that each art pixel covers whole device pixels.
- **Levels are generated per round** (`sim/level.ts`, seeded). Every level is a convex polygon that fully contains the garden band, with a keep-out area in front of the staff. Its layout is mirror-symmetric for fairness. Walls are one slab per edge, and the raycasts use the polygon's edge planes. Tests run on `classicLevel()` unless they pass a level. Brittle obstacles are removed through `removeObstacle` in a deferred job.
- **The bot (`sim/ai.ts`) only uses what a player sees:** it plans with `tracePath` and drives the same `PlayerInput`. Aim steering stops within half a tick's turn, or the bot oscillates forever. It never hooks a moving dish, or it would yank back its own throws. The "hard clearly beats easy" test guards its strength.
- **Animals walk both ways** (`Customer.dir`). Each direction has its own lane, entrance and line order (`QUEUE.*[dir]`).
- **Animal positions are body centers.** The view draws the feet `ANIMAL_FEET` lower and the order bubble above the head, and the lanes in `QUEUE` are chosen so the bubble clears the HUD.
- **Sides swap every round.** The results screen restarts `PlayScene` with `round + 1`. R during a round restarts on the same sides. Music and the global `Audio` wrapper survive scene restarts.
- **The title is a live demo.** Entering `PlayScene` with `screen: 'title'` starts a disposable *playing* sim with two bots. Use the scene's demo pilot, not `sim.screen`, to identify the menu. Starting a match always creates a fresh sim.

## Workflow

- `npm run dev` to play, `npm test` for headless gameplay tests, `npm run typecheck`.
- Dev builds expose `window.__zoo.game` (the sim) and `window.__zoo.phaser` for driving the game from DevTools or CDP.
