---
name: easel
description: Design with a codebase's real React components on Easel, a canvas on this Mac where the person looks, tries and comments. Use whenever they mention Easel, or ask to design, mock up, explore or compare versions of a screen or component, lay out a flow with its states, see every component at once, or show them images or videos to look through.
---

# Easel

The person watches the canvas. You make what is on it, with the `easel` command. A design is a React file that imports the app's own components.

**Run `easel guide` first and follow it.** It is short, always matches the installed version, and has the whole loop: make a project, add frames, look at your own pictures, show it, wait for comments.

What agents get wrong most:

- Import the real components. Never redraw one that exists.
- Run `easel shot` and look at the pictures before the person does.
- After `easel open`, run `easel wait` and keep going back to it. They send comments when they are ready, and you are finished when they say so.
- Never start a second Easel, and never quit the one they have open.
- Designs stay in `.easel/`, which git ignores. Change the app's own files only when they pick a version or ask for it.

If `easel` is not found, it is not installed: https://github.com/theexperiencecompany/easel
