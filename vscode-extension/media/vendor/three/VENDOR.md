three.js r0.186.0 (MIT, see LICENSE), for the orbit's Holodeck station (media/holodeck.js), which loads it with import()
on first use. From https://cdn.jsdelivr.net/npm/three@0.186.0/: build/three.module.min.js, build/three.core.min.js saved
as three.core.js (the name three.module.min.js imports), and from examples/jsm the addons OrbitControls, CSS2DRenderer,
ConvexGeometry, ConvexHull and RoundedBoxGeometry, their `from 'three'` (and ConvexGeometry's '../math/ConvexHull.js')
pointed at the files beside them, since a webview has no import map.
