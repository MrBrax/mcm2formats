# Motocross Madness 2 file formats

Documentation of the files used by Motocross Madness 2, and a browser-based track viewer
with mesh export. Both live in `docs/` and are published as one website.

To run the site locally:

```
pip install -r requirements.txt
mkdocs serve
```

The viewer is in `docs/viewer/`. It is plain JavaScript with no build step, and its format
decoders in `docs/viewer/js/formats/` also run in Node. It includes
[three.js](https://threejs.org) (MIT licence).

The Python scripts in this folder are earlier experiments with the terrain format.

No game files are included. You need your own copy of the game to use the viewer.
