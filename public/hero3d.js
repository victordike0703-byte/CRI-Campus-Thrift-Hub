/* ------------------------------------------------------------------
   CRI Campus Thrift Hub — 3D hero scene v2: "Emerald Crystal Dream"
   Inspired by award-winning crystal/portfolio sites:
   • faceted glass/chrome crystals with glowing etched marks (₦ ✓ ★)
   • fresnel rim-glow shells (custom shader)
   • drifting golden dust (additive particles)
   • SCATTER on page scroll, regroup when you stop
   • drag to spin (inertia), hover to make crystals hum brighter,
     click a crystal for a burst
   Same API as v1: window.initHero3D(container) -> stop() | null
------------------------------------------------------------------- */
(function () {
  'use strict';

  var COL = {
    emerald: 0x2f6652,
    deep:    0x183b31,
    mint:    0x9fd3ac,
    gold:    0xd9a73b,
    goldHi:  0xffd98a,
    rimMint: 0xa8c98c,
    rimGold: 0xffd98a
  };

  /* ---------- procedural textures ---------- */
  function envCanvas() {
    var c = document.createElement('canvas');
    c.width = 512; c.height = 256;
    var x = c.getContext('2d');
    var g = x.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0, '#e6f4ea');
    g.addColorStop(0.42, '#4d7f66');
    g.addColorStop(0.62, '#1d4535');
    g.addColorStop(1, '#0b1f16');
    x.fillStyle = g;
    x.fillRect(0, 0, 512, 256);
    function light(cx, cy, r, col) {
      var rg = x.createRadialGradient(cx, cy, 1, cx, cy, r);
      rg.addColorStop(0, col);
      rg.addColorStop(1, 'rgba(0,0,0,0)');
      x.fillStyle = rg;
      x.fillRect(cx - r, cy - r, r * 2, r * 2);
    }
    light(120, 48, 90, 'rgba(255,246,220,0.95)');   // warm key
    light(390, 70, 70, 'rgba(255,214,130,0.8)');    // gold studio
    light(265, 150, 95, 'rgba(168,201,140,0.55)');  // mint bounce
    return c;
  }

  function softDot(color) {
    var c = document.createElement('canvas');
    c.width = c.height = 64;
    var x = c.getContext('2d');
    var g = x.createRadialGradient(32, 32, 1, 32, 32, 30);
    g.addColorStop(0, color);
    g.addColorStop(0.45, color.replace(/,[\d.]+\)$/, ',0.5)'));
    g.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = g;
    x.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
  }

  function glyphTexture(ch, color) {
    var c = document.createElement('canvas');
    c.width = c.height = 128;
    var x = c.getContext('2d');
    x.font = '700 74px Inter, Arial, sans-serif';
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    x.shadowColor = color;
    x.shadowBlur = 26;
    x.fillStyle = '#f4fbef';
    for (var i = 0; i < 3; i++) x.fillText(ch, 64, 68); // layered glow
    x.shadowBlur = 0;
    x.fillStyle = color;
    x.fillText(ch, 64, 68);
    return new THREE.CanvasTexture(c);
  }

  /* ---------- fresnel rim shell shader ---------- */
  var FRESNEL_VS = [
    'varying vec3 vN;',
    'varying vec3 vV;',
    'void main(){',
    '  vN = normalize(normalMatrix * normal);',
    '  vec4 mv = modelViewMatrix * vec4(position, 1.0);',
    '  vV = normalize(-mv.xyz);',
    '  gl_Position = projectionMatrix * mv;',
    '}'
  ].join('\n');
  var FRESNEL_FS = [
    'uniform vec3 uColor;',
    'uniform float uPower;',
    'uniform float uIntensity;',
    'varying vec3 vN;',
    'varying vec3 vV;',
    'void main(){',
    '  float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), uPower);',
    '  gl_FragColor = vec4(uColor * f * uIntensity, f * uIntensity);',
    '}'
  ].join('\n');

  function initHero3D(container) {
    if (!window.THREE || !container) return null;

    var renderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    } catch (e) { return null; }

    var scene = new THREE.Scene();
    var camera = new THREE.PerspectiveCamera(38, 1, 0.1, 100);

    renderer.setClearColor(0x000000, 0);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.domElement.style.touchAction = 'pan-y';
    container.appendChild(renderer.domElement);

    var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    /* ---------- environment (glass/chrome reflections) ---------- */
    var pmrem = null, envMap = null;
    try {
      var envTex = new THREE.CanvasTexture(envCanvas());
      envTex.mapping = THREE.EquirectangularReflectionMapping;
      pmrem = new THREE.PMREMGenerator(renderer);
      envMap = pmrem.fromEquirectangular(envTex).texture;
      envTex.dispose();
    } catch (e) { /* env is a nicety, not a requirement */ }

    /* ---------- lights ---------- */
    scene.add(new THREE.AmbientLight(0xdfeee2, 0.5));
    var key = new THREE.DirectionalLight(0xfff2d8, 0.9);
    key.position.set(4, 6, 5);
    scene.add(key);
    var rim = new THREE.PointLight(0xd9a73b, 0.85, 30);
    rim.position.set(-5, 2.5, -4);
    scene.add(rim);
    var fill = new THREE.PointLight(0x9fd3ac, 0.4, 30);
    fill.position.set(0, -4, 4);
    scene.add(fill);

    /* ---------- world ---------- */
    var world = new THREE.Group();
    scene.add(world);

    /* dreamy glow behind everything */
    var glow = new THREE.Sprite(new THREE.SpriteMaterial({
      map: softDot('rgba(159,211,172,0.55)'),
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.5
    }));
    glow.scale.set(7.5, 7.5, 1);
    glow.position.z = -2.2;
    world.add(glow);

    /* soft grounding shadow */
    var shadowC = document.createElement('canvas');
    shadowC.width = shadowC.height = 128;
    var sg = shadowC.getContext('2d');
    var sgr = sg.createRadialGradient(64, 64, 6, 64, 64, 62);
    sgr.addColorStop(0, 'rgba(4,18,12,0.42)');
    sgr.addColorStop(1, 'rgba(4,18,12,0)');
    sg.fillStyle = sgr;
    sg.fillRect(0, 0, 128, 128);
    var shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(5.6, 5.6),
      new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(shadowC), transparent: true, depthWrite: false })
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = -1.62;
    world.add(shadow);

    /* ---------- crystal factory ---------- */
    function makeCrystal(opts) {
      var g = new THREE.Group();
      var geo = new THREE.OctahedronGeometry(opts.r, 0);
      geo.applyMatrix4(new THREE.Matrix4().makeScale(1, opts.h / opts.r, 1));

      var bodyMat = new THREE.MeshStandardMaterial({
        color: opts.color,
        flatShading: true,
        roughness: opts.metal ? 0.16 : 0.22,
        metalness: opts.metal ? 0.9 : 0.35,
        transparent: true,
        opacity: opts.opacity != null ? opts.opacity : 0.88,
        emissive: opts.color,
        emissiveIntensity: 0.06
      });
      if (envMap) { bodyMat.envMap = envMap; bodyMat.envMapIntensity = opts.metal ? 1.25 : 0.95; }
      var body = new THREE.Mesh(geo, bodyMat);
      g.add(body);

      var shellMat = new THREE.ShaderMaterial({
        vertexShader: FRESNEL_VS,
        fragmentShader: FRESNEL_FS,
        uniforms: {
          uColor: { value: new THREE.Color(opts.rim) },
          uPower: { value: 2.4 },
          uIntensity: { value: 0.55 }
        },
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      });
      var shell = new THREE.Mesh(geo.clone(), shellMat);
      shell.scale.setScalar(1.05);
      g.add(shell);

      if (opts.glyph) {
        var sp = new THREE.Sprite(new THREE.SpriteMaterial({
          map: glyphTexture(opts.glyph, opts.glyphColor || '#ffd98a'),
          transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.95
        }));
        sp.scale.setScalar(opts.r * 1.5);
        sp.position.set(0, opts.h * 0.18, opts.r * 0.9);
        g.add(sp);
        g.userData.glyph = sp;
      }

      g.position.copy(opts.p);
      g.rotation.set(opts.rx || 0, opts.ry || 0, opts.rz || 0);
      g.userData.body = body;
      g.userData.shell = shellMat;
      g.userData.base = opts.p.clone();
      g.userData.dir = opts.p.clone().normalize().addScalar(0.35).normalize();
      g.userData.bob = { y: opts.p.y, amp: opts.amp || 0.07, speed: opts.speed || 0.9, phase: Math.random() * Math.PI * 2 };
      g.userData.hoverT = 0;
      g.userData.punch = 0;
      g.userData.spin = (Math.random() - 0.5) * 0.25;
      return g;
    }

    var crystals = [
      makeCrystal({ p: new THREE.Vector3(0, 0.08, 0),     r: 0.62, h: 2.15, color: COL.emerald, rim: COL.rimMint, glyph: '₦', glyphColor: '#ffd98a', amp: 0.06, speed: 0.75 }),
      makeCrystal({ p: new THREE.Vector3(-1.38, -0.18, 0.4), r: 0.46, h: 1.15, color: COL.gold, rim: COL.rimGold, opacity: 0.95, metal: true, amp: 0.1, speed: 1.05 }),
      makeCrystal({ p: new THREE.Vector3(1.28, 0.3, -0.15), r: 0.4,  h: 1.75, color: COL.mint,  rim: COL.rimMint, opacity: 0.7,  glyph: '✓', glyphColor: '#bff0c9', amp: 0.12, speed: 1.2 }),
      makeCrystal({ p: new THREE.Vector3(-0.62, -0.55, -0.95), r: 0.5, h: 1.25, color: COL.deep,  rim: COL.rimMint, amp: 0.08, speed: 0.95 }),
      makeCrystal({ p: new THREE.Vector3(0.72, -0.78, 0.78), r: 0.3, h: 0.85, color: COL.gold, rim: COL.rimGold, opacity: 0.95, metal: true, amp: 0.13, speed: 1.4 }),
      makeCrystal({ p: new THREE.Vector3(2.05, -0.52, 0.42), r: 0.28, h: 0.95, color: COL.emerald, rim: COL.rimMint, glyph: '★', glyphColor: '#ffd98a', amp: 0.14, speed: 1.5 }),
      makeCrystal({ p: new THREE.Vector3(-2.12, 0.42, -0.3), r: 0.31, h: 1.05, color: COL.mint, rim: COL.rimMint, opacity: 0.7, amp: 0.15, speed: 1.3 }),
      makeCrystal({ p: new THREE.Vector3(0.22, 1.42, 0.55), r: 0.18, h: 0.55, color: COL.gold, rim: COL.rimGold, opacity: 0.95, metal: true, amp: 0.17, speed: 1.7 })
    ];
    crystals.forEach(function (c) { world.add(c); });

    /* ---------- golden dust (particles) ---------- */
    var DUST = 340;
    var dustGeo = new THREE.BufferGeometry();
    var pos = new Float32Array(DUST * 3);
    var colArr = new Float32Array(DUST * 3);
    var dustBase = [];
    var cGold = new THREE.Color(0xffd98a);
    var cMint = new THREE.Color(0xa8c98c);
    for (var i = 0; i < DUST; i++) {
      var a = Math.random() * Math.PI * 2;
      var rad = 0.9 + Math.random() * 2.6;
      var y = (Math.random() - 0.5) * 3.2;
      var bp = new THREE.Vector3(Math.cos(a) * rad, y, Math.sin(a) * rad * 0.75);
      dustBase.push({ p: bp, ph: Math.random() * Math.PI * 2, sp: 0.25 + Math.random() * 0.6, amp: 0.12 + Math.random() * 0.3 });
      pos[i * 3] = bp.x; pos[i * 3 + 1] = bp.y; pos[i * 3 + 2] = bp.z;
      var cc = Math.random() < 0.6 ? cGold : cMint;
      colArr[i * 3] = cc.r; colArr[i * 3 + 1] = cc.g; colArr[i * 3 + 2] = cc.b;
    }
    dustGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    dustGeo.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
    var dust = new THREE.Points(dustGeo, new THREE.PointsMaterial({
      size: 0.055,
      map: softDot('rgba(255,230,170,0.9)'),
      vertexColors: true,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      sizeAttenuation: true
    }));
    world.add(dust);

    /* ---------- interaction state ---------- */
    var rotY = 0.55, rotX = 0.1, velY = 0, velX = 0;
    var dragging = false, downX = 0, downY = 0, lastX = 0, lastY = 0, moved = 0;
    var mouse = new THREE.Vector2(-2, -2);        // outside = no hover
    var parX = 0, parY = 0, curParX = 0, curParY = 0;
    var scatter = 0, scatterTarget = 0;
    var lastScroll = window.scrollY || 0;
    var running = true, rafId = 0;
    var ray = new THREE.Raycaster();
    var clock = new THREE.Clock();
    var cvs = renderer.domElement;

    function toMouse(e) {
      var r = container.getBoundingClientRect();
      var mx = ((e.clientX - r.left) / r.width) * 2 - 1;
      var my = -(((e.clientY - r.top) / r.height) * 2 - 1);
      parX = Math.max(-1, Math.min(1, mx));
      parY = Math.max(-1, Math.min(1, my));
      if (mx >= -1 && mx <= 1 && my >= -1 && my <= 1) { mouse.x = mx; mouse.y = my; }
      else { mouse.x = -2; mouse.y = -2; }
    }

    function onDown(e) {
      dragging = true; moved = 0;
      downX = lastX = e.clientX; downY = lastY = e.clientY;
      velY = 0; velX = 0;
      if (cvs.setPointerCapture && e.pointerId !== undefined) { try { cvs.setPointerCapture(e.pointerId); } catch (err) {} }
    }
    function onMove(e) {
      toMouse(e);
      if (!dragging) return;
      var dx = e.clientX - lastX, dy = e.clientY - lastY;
      lastX = e.clientX; lastY = e.clientY;
      moved += Math.abs(dx) + Math.abs(dy);
      rotY += dx * 0.008;
      rotX = Math.max(-0.55, Math.min(0.55, rotX + dy * 0.005));
      velY = dx * 0.008; velX = dy * 0.005;
    }
    function onUp() {
      if (dragging && moved < 7) burstAt();  // it was a click/tap
      dragging = false;
    }
    function onScroll() {
      var sy = window.scrollY || 0;
      var d = Math.abs(sy - lastScroll);
      lastScroll = sy;
      scatterTarget = Math.min(1.5, scatterTarget + d * 0.012);
    }
    function onVis() { running = !document.hidden; if (running) loop(); }

    function burstAt() {
      ray.setFromCamera(mouse, camera);
      var hits = ray.intersectObjects(crystals.map(function (c) { return c.userData.body; }));
      if (hits.length) {
        var g = hits[0].object.parent;
        g.userData.punch = 1;
        if (g.userData.glyph) g.userData.glyph.material.opacity = 1.6;
      }
    }

    cvs.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('scroll', onScroll, { passive: true });
    document.addEventListener('visibilitychange', onVis);

    /* ---------- sizing ---------- */
    function resize() {
      var w = container.clientWidth || 320;
      var h = container.clientHeight || 280;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.position.z = camera.aspect < 0.95 ? 10 : 7.2;
      camera.updateProjectionMatrix();
    }
    window.addEventListener('resize', resize);
    resize();

    /* ---------- loop ---------- */
    var hovered = null;
    function loop() {
      if (!running) return;
      rafId = requestAnimationFrame(loop);
      var t = clock.getElapsedTime();

      /* rotation: drag + inertia + idle spin + parallax */
      if (!dragging) {
        if (!reduceMotion) rotY += 0.003 + velY;
        rotY += velY;
        rotX = Math.max(-0.55, Math.min(0.55, rotX + velX));
        velY *= 0.94; velX *= 0.9;
      }
      curParX += (parX - curParX) * 0.045;
      curParY += (parY - curParY) * 0.045;
      world.rotation.y = rotY;
      world.rotation.x = rotX + curParY * 0.06;
      world.rotation.z = reduceMotion ? 0 : curParX * 0.018;

      /* scroll scatter eases out, crystals drift home */
      scatterTarget *= 0.94;
      scatter += (scatterTarget - scatter) * 0.08;

      /* hover raycast (skip while dragging) */
      if (!dragging && mouse.x > -1.5) {
        ray.setFromCamera(mouse, camera);
        var hits = ray.intersectObjects(crystals.map(function (c) { return c.userData.body; }));
        hovered = hits.length ? hits[0].object.parent : null;
      } else hovered = null;

      crystals.forEach(function (g) {
        var u = g.userData;
        var home = u.base;
        if (!reduceMotion) {
          var bobY = Math.sin(t * u.bob.speed + u.bob.phase) * u.bob.amp;
          var sc = 1 + scatter * 1.15;
          g.position.set(
            home.x * sc + u.dir.x * scatter * 1.3,
            home.y + bobY + u.dir.y * scatter * 0.85 + scatter * 0.5,
            home.z * sc + u.dir.z * scatter * 1.3
          );
          g.rotation.y += u.spin * 0.016 + scatter * 0.01;
        }
        /* hover hum + click punch */
        u.hoverT += ((g === hovered ? 1 : 0) - u.hoverT) * 0.12;
        if (u.punch > 0) u.punch = Math.max(0, u.punch - 0.045);
        var s = 1 + u.hoverT * 0.14 + Math.sin(u.punch * Math.PI) * 0.3;
        g.scale.setScalar(s);
        u.shell.uniforms.uIntensity.value = 0.5 + u.hoverT * 0.85 + u.punch * 1.4;
        u.body.material.emissiveIntensity = 0.06 + u.hoverT * 0.22 + u.punch * 0.6;
        if (u.glyph) u.glyph.material.opacity = Math.min(1, 0.95 + u.hoverT * 0.05) * (u.punch > 0 ? 1.4 : 1);
      });

      /* dust drift */
      if (!reduceMotion) {
        var dp = dustGeo.attributes.position.array;
        for (var i = 0; i < DUST; i++) {
          var d = dustBase[i];
          dp[i * 3]     = d.p.x + Math.sin(t * d.sp + d.ph) * d.amp + scatter * d.p.x * 0.35;
          dp[i * 3 + 1] = d.p.y + Math.cos(t * d.sp * 0.8 + d.ph) * d.amp * 0.8 + scatter * 0.9;
          dp[i * 3 + 2] = d.p.z + Math.sin(t * d.sp * 0.7 + d.ph * 2.0) * d.amp;
        }
        dustGeo.attributes.position.needsUpdate = true;
        dust.rotation.y = t * 0.02;
      }

      glow.material.opacity = 0.42 + Math.sin(t * 0.8) * 0.06 + scatter * 0.2;

      renderer.render(scene, camera);
    }
    loop();
    if (reduceMotion) { /* one calm frame is enough */ }

    /* ---------- teardown ---------- */
    return function stop() {
      running = false;
      cancelAnimationFrame(rafId);
      cvs.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('scroll', onScroll);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('resize', resize);
      scene.traverse(function (o) {
        if (o.geometry) o.geometry.dispose();
        if (o.material) {
          (Array.isArray(o.material) ? o.material : [o.material]).forEach(function (mm) {
            if (mm.map) mm.map.dispose();
            mm.dispose();
          });
        }
      });
      if (pmrem) pmrem.dispose();
      if (renderer.domElement.parentNode === container) container.removeChild(renderer.domElement);
      renderer.dispose();
    };
  }

  window.initHero3D = initHero3D;
})();
