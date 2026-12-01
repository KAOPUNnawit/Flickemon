const ROOT = require('path').join(__dirname, '..') + '/';
// Code derivation + the wiring between UI, engine, worker and transport.
const fs=require('fs');
let pass=0,fail=0;
const check=(n,c,d='')=>c?(console.log('  PASS  '+n),pass++):(console.log('  FAIL  '+n+(d?' -> '+d:'')),fail++);
const R=f=>fs.readFileSync(ROOT + ''+f,'utf8');

(async()=>{
  const pvp=await import(ROOT + 'background/pvp.js');

  console.log('\n=== 6-digit code ===');
  const c1=pvp.codeForUid('abc123'), c2=pvp.codeForUid('abc123');
  check('always 6 digits', /^\d{6}$/.test(c1), c1);
  check('stable for the same uid', c1===c2);
  check('differs for another uid', pvp.codeForUid('xyz789')!==c1);
  const codes=new Set();
  for(let i=0;i<5000;i++) codes.add(pvp.codeForUid('uid-firebase-'+i));
  check('well spread (<1% collisions over 5000 uids)', codes.size>4950, `${codes.size}/5000 unique`);
  check('all six digits kept, zero-padded', [...codes].every(c=>c.length===6));

  console.log('\n=== transport surface ===');
  for (const fn of ['openLobby','readBattle','joinBattle','submitAction','commitTurn','closeLobby'])
    check(`exports ${fn}`, typeof pvp[fn]==='function');

  console.log('\n=== wiring ===');
  const sw=R('background/service-worker.js'), eng=R('content/flickemon-engine.js'), ui=R('content/flickemon-ui.js');
  for (const t of ['PVP_MY_CODE','PVP_OPEN','PVP_READ','PVP_JOIN','PVP_ACTION','PVP_COMMIT','PVP_CLOSE'])
    check(`worker routes ${t}`, sw.includes(`async ${t}(`));
  check('engine bridges every route', ['pvpMyCode','pvpOpen','pvpRead','pvpJoin','pvpAction','pvpCommit','pvpClose']
        .every(m=>eng.includes(m+'(')));
  check('engine builds a battle team', /buildPvpTeam\s*\(/.test(eng));
  check('and the roster is sized by the format', /buildPvpTeam\s*\(size/.test(eng));

  console.log('\n=== header button ===');
  const hdr=ui.slice(ui.indexOf('<div class="header-actions">'), ui.indexOf('<!-- Options Popover Menu -->'));
  check('PVP button present', hdr.includes('pvp-header-btn'));
  check('sits beside the mode switch', hdr.indexOf('mode-switch')<hdr.indexOf('pvp-header-btn'));
  check('before the ⋮ menu', hdr.indexOf('pvp-header-btn')<hdr.indexOf('menu-trigger-btn'));
  check('uses an inline SVG, not emoji', hdr.includes('${swordsSvg}'));
  check('opens the PVP modal', ui.includes('this.openPvp()'));

  console.log('\n=== no external pages ===');
  const p=R('content/flickemon-pvp.js');
  check('no window.open', !p.includes('window.open'));
  check('no target=_blank', !p.includes('_blank'));
  check('renders into the extension modal', p.includes('createModalOverlay'));

  console.log('\n=== Mega Evolve, on the battle screen ===');
  {
    // Source assertions on the gate; the button itself is driven in
    // test_battle_scene.js and through a whole PVP battle in test_pvp_flow.js.
    // Comments are stripped first -- prose about a rule has satisfied one of
    // these checks before now.
    const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const p = strip(R('content/flickemon-pvp.js'));
    const scene = strip(R('content/flickemon-battle-scene.js'));

    check('the button exists', /bs-mega/.test(scene));
    check('it is drawn only when it can be used', /opts\.canMega \?/.test(scene) && /canMega: this\.canMegaNow\(\)/.test(p));
    check('arming does not send anything', /\[data-mega\]'[^\n]*megaArmed: !opts\.megaArmed/.test(scene));
    check('the move carries it', /if \(opts\.megaArmed && opts\.canMega\) action\.mega = true/.test(scene));

    // Four conditions, and every one of them matters:
    const gate = p.slice(p.indexOf('canMegaNow() {'), p.indexOf('canMegaNow() {') + 400);
    check('needs a stone', /me\.megaKey/.test(gate));
    check('not already transformed', /megaOn !== true/.test(gate));
    check('not fainted', /me\.hp > 0/.test(gate));
    check('and not already spent this battle', /megaUsedBy/.test(gate));

    // Spent-ness is read off the team rather than stored, so it cannot drift
    // out of step with what is actually on the field.
    check('spent is derived from the team, not a flag',
        /megaUsedBy\(team\)\s*\{[\s\S]{0,200}?megaOn === true/.test(p));
    check('no separate used-flag on the document',
        !/hostMegaUsed|guestMegaUsed/.test(p));

    // The menu is drawn once per turn, so availability is checked again when
    // the move is sent rather than trusted from the drawing.
    check('availability is re-checked when the move is sent',
        /a\.mega && !this\.canMegaNow\(\)/.test(p));

    // Armed state belongs to one menu: every menu PVP draws starts unarmed,
    // and only the button flips it.
    check('every turn starts unarmed', !/megaArmed:\s*true/.test(p) && !/megaArmed/.test(p));
    check('the transformation is animated once, from its own event', /case 'mega':/.test(scene)
        && /Mega Evolved into/.test(R('content/flickemon-battle.js')));

    const css = R('content/styles.css');
    check('the button is styled', /\.bs-mega\b/.test(css));
    check('the armed state is visible', /\.bs-mega\.armed/.test(css));
    check('reduced motion skips the animations', /if \(!el \|\| typeof el\.animate !== 'function' \|\| this\.reduced/.test(scene));
  }

  console.log('\n=== shinies are marked everywhere a Pokémon is drawn ===');
  {
    const p = R('content/flickemon-pvp.js')
        .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

    // Each of these draws a Pokémon at small size, where the sprite alone does
    // not say "shiny" -- a shiny Gyarados is just a red Gyarados at 48px.
    const drawn = ['pvp-team-chip', 'pvp-roster-sprite'];
    for (const cls of drawn) {
      const at = p.indexOf(cls);
      check(`${cls} marks shiny`, at > 0 && /is-shiny/.test(p.slice(at - 60, at + 260)),
          'the sprite is right but nothing says it is shiny');
    }
    const scene = R('content/flickemon-battle-scene.js');
    check('the battle bench marks shiny', /bs-bench-mon\$\{c\.shiny \? ' is-shiny'/.test(scene));
    check('the battle sprites do too', /classList\.toggle\('is-shiny', c\.shiny === true\)/.test(scene));
    check('and the nameplates carry the ✦', /bs-mark shiny/.test(scene));

    const css = R('content/styles.css');
    check('chips and bench have a shiny treatment',
        /\.pvp-team-chip\.is-shiny/.test(css) && /\.bs-bench-mon\.is-shiny/.test(css));

    // The rule that was overturned when team sizes were made exact. The copy
    // saying otherwise was unreachable, but a future reader would believe it.
    check('nothing still offers a short team',
        !/you are a Pokémon down/.test(p));
  }

  console.log('\n=== security rules cover battles ===');
  const rules=R('firestore.rules');
  check('battles matched', rules.includes('match /battles/{code}'));
  check('writes limited to participants', rules.includes("resource.data.guest == request.auth.uid"));
  check('only the host may delete', /allow delete: if signedInStudent\(\)\s*&& resource\.data\.host == request\.auth\.uid/.test(rules));
  check('still default-deny at the end', rules.includes('match /{document=**}'));

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail?1:0);
})();
