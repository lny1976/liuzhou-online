import * as THREE from 'three';

// Bind only outdoor map materials. Never infer eligibility from colour, roughness, or
// the global scene (which also contains avatars, vehicle paint and indoor furniture).
const profiles = {
  lane: 'roadAsphalt roadMinorAsphalt',
  path:
    'roadSidewalk roadFootway parkPath urbanParkPath fqStoneLight fqStoneWarm fqStoneDark fqWood ' +
    'cbdPlazaLight cbdPlazaWarm ybStoneLight ybStoneWarm urbanPlazaLight urbanPlazaWarm urbanPlazaDark urbanParkWood',
  lip:
    'roadCurb embankmentCoping urbanWallCap bridgeConcrete bridgeRailing bridgeSteelTruss bridgeTowerWhite ' +
    'bridgeArchAccent bridgeCapTeal bridgeCream bridgeOrangeTrim bridgeRailRed bridgePier bridgeGoldPlaque',
  ground: 'terrainPrimary terrainMountain parkTerrace urbanTurfGreen',
  roof: 'buildingRoof buildingRoofVC buildingFarVC',
  tile:
    'buildingPitchedRoof cbdQilouRoof ybTileDark ybTileMid ybRidgeWhite myGlazedOrange urbanParkTile ' +
    'urbanCanopyWhite urbanCanopySteel fqCanopyWhite fqCanopyBlue fqCanopyAmber',
  tree: 'fqFoliage ybForestDark ybForestMid urbanTreeFoliageLight urbanTreeFoliageDark urbanTreeBauhinia cbdPalmFrond',
};
const rules = {
  lane: ['uLzCover.x', '.65', '.88'],
  path: ['uLzCover.x*1.32+uLzCover.y*.31', '.56', '.86'],
  lip: ['uLzCover.y*.92', '.70', '.93'],
  ground: ['uLzCover.w', '.34', '.84'],
  roof: ['uLzCover.y', '.45', '.86'],
  tile: ['uLzCover.y', '.32', '.78'],
  tree: ['uLzCover.z', '-.22', '.78'],
  leaf: ['uLzCover.z', '-.68', '.48'],
};

// Smooth, tileable fields in world metres. Filtered mip levels prevent the roof pattern
// from sparkling at the horizon. The texture is allocated only while snow is present.
function* makeGrain() {
  const size = 128,
    buf = new Uint8Array(size * size * 4);
  let seed = 27761;
  function octave(n, channel, gain) {
    const noise = new Float32Array(n * n);
    for (let k = 0; k < noise.length; k++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      noise[k] = seed / 4294967296;
    }
    for (let y = 0; y < size; y++) {
      const fy = (y * n) / size,
        j = Math.floor(fy),
        j1 = (j + 1) % n;
      let v = fy - j;
      v *= v * (3 - 2 * v);
      for (let x = 0; x < size; x++) {
        const fx = (x * n) / size,
          i = Math.floor(fx),
          i1 = (i + 1) % n;
        let u = fx - i;
        u *= u * (3 - 2 * u);
        const v0 = noise[j * n + i] * (1 - u) + noise[j * n + i1] * u;
        const v1 = noise[j1 * n + i] * (1 - u) + noise[j1 * n + i1] * u;
        buf[(y * size + x) * 4 + channel] += Math.round(gain * (v0 * (1 - v) + v1 * v));
      }
    }
  }
  octave(6, 0, 154);
  yield;
  octave(16, 0, 72);
  yield;
  octave(34, 0, 29);
  yield;
  octave(35, 1, 166);
  yield;
  octave(92, 1, 89);
  const tex = new THREE.DataTexture(buf, size, size);
  tex.name = 'SnowPatchGrain';
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

const declaration = /* glsl */ `
  uniform vec4 uLzCover, uLzBounds;
  uniform vec3 uLzSeason;
  uniform vec2 uLzWindExposure;
  uniform sampler2D uLzShelter, uLzGrain;
  float lzShelterValue(ivec2 texel, float y, float crown) {
    vec2 h=texelFetch(uLzShelter,clamp(texel,ivec2(0),textureSize(uLzShelter,0)-1),0).rg;
    return max(smoothstep(.30,.66,h.x-y),crown*fract(h.y)*smoothstep(1.,2.,floor(h.y)-y));
  }
  float lzExposure(vec2 uv, float y, float crown) {
    vec2 p=uv*vec2(textureSize(uLzShelter,0))-.5;
    ivec2 i=ivec2(floor(p));
    vec2 f=fract(p);
    return mix(mix(lzShelterValue(i,y,crown),lzShelterValue(i+ivec2(1,0),y,crown),f.x),
               mix(lzShelterValue(i+ivec2(0,1),y,crown),lzShelterValue(i+ivec2(1),y,crown),f.x),f.y);
  }
`;
function coating(key) {
  const [fraction, lower, upper] = rules[key];
  const leaves = key === 'tree' || key === 'leaf';
  const lane = key === 'lane';
  const wet = lane || key === 'path';
  return /* glsl */ `
    if (uLzSeason.x > .0001) {
      vec3 lzN = inverseTransformDirection(normal,viewMatrix);
      float face = smoothstep(${lower},${upper},lzN.y);
      ${key === 'leaf' ? 'face=.47+.53*face;' : ''}
      if (face > .001) {
        vec3 p = cameraPosition - vViewPosition * mat3(viewMatrix);
        vec2 s = (p.xz-uLzBounds.xy)*uLzBounds.z;
        float edge = min(min(s.x,s.y),min(1.-s.x,1.-s.y));
        float exposed = 1.;
        if (edge>0. && uLzBounds.w>.5) {
          float overhead = lzExposure(s,p.y,${leaves ? '0.' : '.50'});
          exposed -= overhead * smoothstep(0.,.058,edge);
        }
        vec2 xy = p.xz + p.y*vec2(.19,.23);
        vec2 noiseLz = texture2D(uLzGrain,xy*${leaves ? '.097' : '.041'}).rg;
        float amount = clamp(${fraction},0.,1.);
        // Leeward slopes retain more snow. Only the prevailing wind changes the pattern,
        // not every short gust. Strongly lit faces lose the last patches first during thaw.
        float lee = dot(lzN.xz,uLzWindExposure);
        float lum = dot(outgoingLight,vec3(.25,.62,.13));
        float grain = dot(noiseLz,vec2(.74,.26)) + lee - .15*uLzSeason.z*smoothstep(.18,.6,lum);
        float fleck = smoothstep(.46,.74,grain+amount*.33);
        float coverage = min(.94,amount*(.32+fleck*.70)+fleck*smoothstep(.0,.24,amount)*.20);
        ${lane ? 'coverage *= .79;' : ''}
        float mask = face*exposed*coverage;
        float night = uLzSeason.y;
        vec3 shade = vec3(.44,.58,.77);
        vec3 light = vec3(1.04,1.08,1.10);
        vec3 snow = mix(shade,light,smoothstep(.065,.52,lum+.16*lzN.x+.08*lzN.z))*(.94+noiseLz.y*.12);
        snow = mix(snow,vec3(.108,.182,.288)+min(outgoingLight*.82,vec3(.65)),night);
        ${
          wet
            ? `
        float melt = face*exposed*uLzSeason.z*(.55+noiseLz.x*.65);
        float skim = 1.-abs(dot(normal,normalize(vViewPosition)));
        outgoingLight *= 1.-melt*.32;
        outgoingLight += vec3(.19,.27,.37)*skim*skim*melt*(1.-night*.71);
        `
            : ''
        }
        outgoingLight = mix(outgoingLight,snow,mask);
      }
    }
  `;
}

function classify(node) {
  const name = node.material?.name || '';
  if (/^MonorailStationDeckMat$|Walkable(?:Plaza)?VC$/.test(name)) return 'path';
  if (/SolidArchVC$|(?:Tower|Mall)SolidVC$|RoofVC$|GraniteVC$|^MonorailStationArchMat$/.test(name)) return 'tile';
  if (/TreesVC$|FoliageVC$|CrownMat$/.test(name)) return 'tree';
  if (/HillVC$/.test(name)) return 'ground';
  if (
    /(?:River(?:Tree|Bauhinia)|Roadside(?:Bauhinia|Banyan|Camphor|Green|Golden)|Park(?:Tree|Bauhinia)|MedianTree)Crowns|BauhiniaCanopy|_Crown_|_Inst_canopy|Trees?CrownLeaves|TreesLeaves(?:Near|Far)/.test(
      node.name
    )
  )
    return 'leaf';
  if (/^(?:Streetscape_TreeBedGrass)$/.test(node.name)) return 'ground';
  if (/^PavilionPlazaFoliage$/.test(node.name)) return 'tree';
  if (
    /^(?:LongchengFiveEaves|LongchengTowerTileRoofs|Qingyun_RoofBlue|Library_RoofCanopies|Station_RoofOverhangs|SportsCenter_SculptedRoofs|UpperFloorsAndRoofs|Streetscape_Cafe(?:Red|Teal)Canopy[AB]|MuseumRoofGarden)$/.test(
      node.name
    )
  )
    return 'tile';
  if (
    /^(?:FengqingPromenadePaving|UpperPlazaDeckAndStairs|LongchengTowerDeckFloors|Maanshan_HikingStairs|(?:Library|Station|SportsCenter)_WalkablePlazas?|PortRiversideStone|CourtTiles)$|^SchoolRooftopWalkableDeck_/.test(
      node.name
    )
  )
    return 'path';
  if (/BusShelterFrames|PavilionRoof|^LiudongSkins/.test(node.name)) return 'tile';
  if (/^LiudongBases/.test(node.name)) return 'path';
  return '';
}

export function createSnowSurfaces(engine, shared) {
  const patched = new Map();
  const u = {
    ...shared,
    uLzCover: { value: new THREE.Vector4(0, 0, 0, 0) },
    uLzSeason: { value: new THREE.Vector3() },
    uLzWindExposure: { value: new THREE.Vector2() },
    uLzGrain: { value: null },
  };
  function detach(event) {
    const mat = event.target;
    const original = patched.get(mat);
    if (!original) return;
    mat.removeEventListener('dispose', detach);
    mat.onBeforeCompile = original.compile;
    mat.customProgramCacheKey = original.program;
    mat.needsUpdate = true;
    patched.delete(mat);
  }
  function attach(mat, key) {
    if (!key || !mat || patched.has(mat) || !(mat.isMeshStandardMaterial || mat.isMeshToonMaterial)) return;
    const compile = mat.onBeforeCompile,
      program = mat.customProgramCacheKey;
    const defaultKey = program === THREE.Material.prototype.customProgramCacheKey ? program.call(mat) : null;
    const overlay = coating(key);
    mat.onBeforeCompile = function (shader, renderer) {
      compile.call(this, shader, renderer);
      if (shader.fragmentShader.includes('uniform vec4 uLzCover')) return;
      Object.assign(shader.uniforms, u);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\n' + declaration)
        .replace('#include <opaque_fragment>', overlay + '\n#include <opaque_fragment>');
    };
    mat.customProgramCacheKey = function () {
      return (defaultKey ?? program.call(this)) + '_lz_winter_' + key;
    };
    mat.needsUpdate = true;
    patched.set(mat, { compile, program });
    mat.addEventListener('dispose', detach);
  }
  for (const [key, names] of Object.entries(profiles)) {
    for (const name of names.split(' ')) attach(engine.materials.materials[name], key);
  }

  function register(group) {
    group?.traverse((n) => {
      if (n.isMesh && !patched.has(n.material)) attach(n.material, classify(n));
    });
  }
  for (const key of [
    'LandmarksLayer',
    'UrbanDistrictsLayer',
    'PublicSchoolsLayer',
    'SkyMonorailLayer',
    'BauhiniaBlossomLayer',
    'LiuzhouMixCLayer',
    'LiuZongyuanStatueLayer',
    'OrientalPearlTowerLayer',
    'StreetChunkStreamer',
  ])
    register(engine.layers.get(key));
  const streetLayer = engine.layers.get('StreetChunkStreamer');
  const stream = streetLayer?.getObjectByName('StreamedStreetChunks') || streetLayer;
  const prepared = new WeakSet();
  function prepareChunk(group) {
    register(group);
    prepared.add(group);
  }
  const onAdd = ({ child }) => {
    if (!prepared.delete(child)) register(child);
  };
  stream?.addEventListener('childadded', onAdd);

  // Spread noise generation across the first shelter slices. The terrain shader
  // uploads the mip chain while the coat is still hidden, ahead of the first flakes.
  let grainJob = null;
  function update(state, night, ready) {
    if (!u.uLzGrain.value) {
      grainJob ??= makeGrain();
      let step;
      do {
        step = grainJob.next();
      } while (ready && !step.done);
      if (step.done) {
        u.uLzGrain.value = step.value;
        grainJob = null;
      }
    }
    if (!ready) return hide();
    u.uLzCover.value.fromArray(state.snowCover);
    u.uLzWindExposure.value.set(state.baseWindX, state.baseWindZ).multiplyScalar(0.038).clampLength(0, 0.21);
    u.uLzSeason.value.set(Math.max(state.residue, state.thawWetness), night, state.thawWetness);
  }

  function hide() {
    u.uLzSeason.value.set(0, 0, 0);
  }
  function reset() {
    hide();
    grainJob = null;
    u.uLzCover.value.set(0, 0, 0, 0);
    u.uLzGrain.value?.dispose();
    u.uLzGrain.value = null;
  }
  function dispose() {
    reset();
    stream?.removeEventListener('childadded', onAdd);
    for (const mat of patched.keys()) detach({ target: mat });
  }
  return { register, prepareChunk, update, reset, dispose, count: () => patched.size };
}
