// app.js — Word Duel online client. Renders from server snapshots; sends intents.
(function () {
  const socket = io();

  const ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
  const GRID_COLS = 5, MAX_INDEX = 26;
  const rowOf = k => Math.floor(k / GRID_COLS);
  const colOf = k => k % GRID_COLS;

  // local view state
  let snap = null;          // latest server snapshot
  let mySeat = "watch";     // 0 | 1 | 'watch'
  let roomCode = null;
  let mode = null;          // 'swap' | 'lock' | null (local interaction)
  let swapTeam = null;      // board being swapped on
  let swapSel = null;       // first tile index for swap
  let wordSel = [];         // first tile index for lock
  let dragFrom = null;
  let timeLeft = 0;
  let isHotseat = false;   // true when playing both teams on one screen
  let uiMode = 'hotseat';  // 'hotseat' | 'online' (lobby view)

  const $ = id => document.getElementById(id);
  const lobby = $("lobby"), gameArea = $("gameArea"), boardsEl = $("boards");
  const turnbar = $("turnbar"), overlay = $("overlay"), modal = $("modal");

  function esc(s){return String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));}
  function teamColor(t){return t===0?'var(--a)':'var(--b)';}
  function other(t){return t===0?1:0;}

  function toast(msg){
    let t=document.querySelector('.toast');
    if(!t){ t=document.createElement('div'); t.className='toast'; document.body.appendChild(t); }
    t.textContent=msg; t.classList.add('show');
    clearTimeout(t._h); t._h=setTimeout(()=>t.classList.remove('show'),2200);
  }
  function log(html){
    const el=$("log"); if(!el) return;
    const d=document.createElement('div'); d.className='log-line'; d.innerHTML=html; el.prepend(d);
  }

  function lineBetween(a,b){
    const r1=rowOf(a),c1=colOf(a),r2=rowOf(b),c2=colOf(b);
    const dr=r2-r1,dc=c2-c1,adr=Math.abs(dr),adc=Math.abs(dc);
    if(!((dr===0)||(dc===0)||(adr===adc))) return null;
    const steps=Math.max(adr,adc),sr=Math.sign(dr),sc=Math.sign(dc),out=[];
    for(let i=0;i<=steps;i++){const r=r1+sr*i,c=c1+sc*i,k=r*GRID_COLS+c; if(k<0||k>=MAX_INDEX||c<0||c>=GRID_COLS) return null; out.push(k);}
    return out;
  }

  // ---------- lobby actions ----------
  // ----- mode switch (top bar) -----
  function setUiMode(m){
    uiMode=m;
    document.getElementById('msHot').classList.toggle('active', m==='hotseat');
    document.getElementById('msOnline').classList.toggle('active', m==='online');
    // Only affects the LOBBY view; if already in a game, switching starts fresh.
    if(gameArea.style.display==='block'){
      // leaving current game to change mode
      location.href = location.pathname + (m==='online' ? '' : '');
      return;
    }
    document.getElementById('lobbyHot').style.display = (m==='hotseat')?'grid':'none';
    document.getElementById('lobby').style.display = (m==='online')?'grid':'none';
  }
  document.getElementById('msHot').addEventListener('click',()=>setUiMode('hotseat'));
  document.getElementById('msOnline').addEventListener('click',()=>setUiMode('online'));

  // ----- hotseat: create a private room controlling both teams -----
  document.getElementById('hotStartBtn').addEventListener('click',()=>{
    const names=[$("hName0").value||"Team A", $("hName1").value||"Team B"];
    const rounds=parseInt($("hRounds").value,10)||10;
    const seconds=parseInt($("hSeconds").value,10)||10;
    socket.emit("create",{names,rounds,seconds,hotseat:true},res=>{
      if(!res||!res.ok){ toast("Could not start hotseat"); return; }
      isHotseat=true;
      enterRoom(res.code,0);
    });
  });

  $("createBtn").addEventListener('click',()=>{
    const names=[$("cName0").value||"Team A", $("cName1").value||"Team B"];
    const rounds=parseInt($("cRounds").value,10)||10;
    const seconds=parseInt($("cSeconds").value,10)||10;
    socket.emit("create",{names,rounds,seconds},res=>{
      if(!res||!res.ok){ toast("Could not create room"); return; }
      enterRoom(res.code,res.seat);
    });
  });

  $("joinBtn").addEventListener('click',()=>{
    const code=($("joinCode").value||"").toUpperCase().trim();
    if(code.length<4){ toast("Enter a 4-character code"); return; }
    const seatRaw=$("joinSeat").value;
    const seat = seatRaw==='watch'?'watch':parseInt(seatRaw,10);
    socket.emit("join",{code,seat},res=>{
      if(!res||!res.ok){ toast(res&&res.error||"Join failed"); return; }
      enterRoom(res.code,res.seat);
      if(res.snapshot){ snap=res.snapshot; timeLeft=res.timeLeft||0; renderAll(); }
    });
  });

  // auto-join from ?room=CODE
  const params=new URLSearchParams(location.search);
  if(params.get('room')){ $("joinCode").value=params.get('room').toUpperCase(); }

  function enterRoom(code,seat){
    roomCode=code; mySeat=seat;
    document.getElementById('lobbyHot').style.display="none";
    lobby.style.display="none"; gameArea.style.display="block";
    turnbar.style.display="flex"; $("leaveBtn").style.display="inline-block";
    $("roomCode").textContent=code;
    $("seatSel").value=String(seat);
    // In hotseat, hide room-sharing + seat picker (one player runs both sides).
    const share=document.getElementById('copyBtn');
    const seatPick=document.querySelector('.seatpick');
    const roomLabel=document.querySelector('.roombar > span:first-child');
    if(share) share.style.display = isHotseat ? 'none' : '';
    if(seatPick) seatPick.style.display = isHotseat ? 'none' : '';
    if(roomLabel) roomLabel.style.display = isHotseat ? 'none' : '';
    buildBoards();
    updateSeatInfo();
    // Don't leak a hotseat room code into the URL.
    history.replaceState(null,"", isHotseat ? location.pathname : `?room=${code}`);
  }

  $("leaveBtn").addEventListener('click',()=>location.href=location.pathname);
  $("copyBtn").addEventListener('click',()=>{
    const url=`${location.origin}${location.pathname}?room=${roomCode}`;
    navigator.clipboard?.writeText(url).then(()=>toast("Invite link copied!"),()=>toast(url));
  });
  $("seatSel").addEventListener('change',()=>{
    const v=$("seatSel").value;
    const seat = v==='watch'?'watch':parseInt(v,10);
    socket.emit("takeSeat",{seat},res=>{
      if(!res||!res.ok){ toast(res&&res.error||"Seat taken"); $("seatSel").value=String(mySeat); return; }
      mySeat=res.seat; updateSeatInfo(); renderAll();
    });
  });
  $("newGameBtn").addEventListener('click',()=>socket.emit("newgame",{},()=>{}));
  $("endTurnBtn").addEventListener('click',()=>{
    if(!canAct()) return;
    socket.emit("action",{type:"end"},r=>{ if(!r.ok) toast(r.error); });
    clearLocalMode();
  });
  $("helpBtn").addEventListener('click',showHelp);
  overlay.addEventListener('click',e=>{ if(e.target===overlay && (!snap||!snap.over)) overlay.classList.remove('show'); });

  function updateSeatInfo(){
    const el=$("seatInfo");
    if(isHotseat){ el.textContent="🎮 Hotseat — you control both teams"; return; }
    if(mySeat==='watch') el.textContent="Spectating";
    else if(snap) el.textContent="Playing as "+snap.teams[mySeat].name;
    else el.textContent="Playing as Team "+(mySeat===0?"A":"B");
  }
  function canAct(){
    if(!snap || snap.over) return false;
    if(isHotseat) return true; // controls both teams locally
    return (mySeat===0||mySeat===1) && mySeat===snap.cur;
  }
  // The team THIS client is acting as right now. In hotseat it's the current team.
  function myTeam(){ return isHotseat ? (snap?snap.cur:0) : mySeat; }

  // ---------- socket events ----------
  socket.on("state", s=>{ snap=s; if(typeof s.timeLeft==='number') timeLeft=s.timeLeft; if(s.room) $("roomCode").textContent=s.room.code; renderAll(); updateSeatInfo(); });
  socket.on("tick", d=>{ timeLeft=d.timeLeft; renderTimer(); });
  socket.on("log", d=>log(d.html));
  socket.on("move", ev=>{ /* could animate */ });
  socket.on("gameover", d=>{ if(snap) snap.over=true; showResult(d.snapshot,d.winner); });
  socket.on("connect", ()=>{ if(roomCode && mySeat!=null){ /* reconnect: rejoin */ socket.emit("join",{code:roomCode,seat:mySeat},()=>{}); } });
  socket.on("disconnect", ()=>toast("Disconnected — reconnecting…"));

  // ---------- board build/render ----------
  function buildBoards(){
    boardsEl.innerHTML='';
    for(let ti=0;ti<2;ti++){
      const board=document.createElement('div');
      board.className='board '+(ti===0?'teamA':'teamB'); board.id='board'+ti;

      const head=document.createElement('div'); head.className='bhead';
      const nameIn=document.createElement('input'); nameIn.className='tname'; nameIn.id='name'+ti; nameIn.maxLength=18;
      nameIn.addEventListener('input',e=>socket.emit("rename",{team:ti,name:e.target.value}));
      const score=document.createElement('div'); score.className='score'; score.id='score'+ti;
      head.appendChild(nameIn); head.appendChild(score);

      const actions=document.createElement('div'); actions.className='boardControls';
      const swapBtn=document.createElement('button'); swapBtn.className='btn'; swapBtn.id='swap'+ti; swapBtn.style.background=teamColor(ti);
      const lockBtn=document.createElement('button'); lockBtn.className='btn'; lockBtn.id='lock'+ti; lockBtn.textContent='🔒 Lock word'; lockBtn.style.background='#2f6b43';
      actions.appendChild(swapBtn); actions.appendChild(lockBtn);
      swapBtn.addEventListener('click',()=>startSwap(ti));
      lockBtn.addEventListener('click',()=>startLock(ti));

      const grid=document.createElement('div'); grid.className='grid'; grid.id='grid'+ti;
      const hint=document.createElement('div'); hint.className='hint'; hint.id='hint'+ti;
      const words=document.createElement('div'); words.className='words';
      words.innerHTML='<div class="words-title">Locked words</div><div class="chips" id="chips'+ti+'"></div>';

      board.appendChild(head); board.appendChild(actions); board.appendChild(grid); board.appendChild(hint); board.appendChild(words);
      boardsEl.appendChild(board);
    }
  }

  function startSwap(team){
    if(!snap||snap.over) return;
    if(!canAct()){ flash(team, mySeat==='watch'?"Spectators can't play.":"It's not your turn."); return; }
    if(snap.usedSwap){ flash(team,"You've already swapped this turn."); return; }
    mode='swap'; swapTeam=team; swapSel=null; wordSel=[];
    const sabo=team!==myTeam();
    setFlag(sabo?'SABOTAGE: swap 2 tiles on opponent board':'BUILD: swap 2 tiles on your board', sabo);
    renderAll();
  }
  function startLock(team){
    if(!snap||snap.over) return;
    if(!canAct()){ flash(team, mySeat==='watch'?"Spectators can't play.":"It's not your turn."); return; }
    if(team!==myTeam()){ flash(team,"Lock words on your OWN board only."); return; }
    if(snap.usedLock){ flash(team,"You've already locked this turn."); return; }
    mode='lock'; swapTeam=null; swapSel=null; wordSel=[];
    setFlag('LOCK: click first & last tile — any straight line (↔ ↕ ⤡ ⤢)', false);
    renderAll();
  }
  function clearLocalMode(){ mode=null; swapTeam=null; swapSel=null; wordSel=[]; dragFrom=null; setFlag('Choose action',false); renderAll(); }
  function setFlag(txt,sabo){ const f=$("modeFlag"); if(f){ f.textContent=txt; f.className='modeflag'+(sabo?' sabo':''); } }
  function flash(team,msg){ const h=$("hint"+team); if(h) h.textContent=msg; }

  function onTileClick(team,idx){
    if(!snap||snap.over||!canAct()) return;
    const tm=snap.teams[team];
    if(mode==='swap'){
      if(team!==swapTeam){ flash(team,"Finish the swap on the chosen board."); return; }
      if(tm.locked.includes(idx)){ flash(team,"That tile is locked."); return; }
      if(swapSel===null){ swapSel=idx; }
      else { if(swapSel===idx){ swapSel=null; renderAll(); return; } doSwap(team,swapSel,idx); return; }
      renderAll(); return;
    }
    if(mode==='lock'){
      if(team!==myTeam()) return;
      if(wordSel.length===0){ wordSel=[idx]; }
      else if(wordSel.length===1){
        const a=wordSel[0], b=idx;
        if(a===b){ wordSel=[]; flash(team,"Pick a different end tile."); renderAll(); return; }
        const line=lineBetween(a,b);
        if(!line){ flash(team,"Not a straight line (row, column, or diagonal)."); wordSel=[]; renderAll(); return; }
        doLock(a,b); return;
      }
      renderAll(); return;
    }
    flash(team,"Pick an action first: Swap or Lock.");
  }

  function doSwap(team,i,j){
    socket.emit("action",{type:"swap",team,i,j},r=>{ if(!r.ok){ toast(r.error); } });
    clearLocalMode();
  }
  function doLock(a,b){
    socket.emit("action",{type:"lock",a,b},r=>{ if(!r.ok){ toast(r.error); flash(mySeat,r.error); } });
    clearLocalMode();
  }

  function renderAll(){
    if(!snap) return;
    for(let ti=0;ti<2;ti++){
      const tm=snap.teams[ti];
      const board=$("board"+ti);
      const isActive = ti===snap.cur && !snap.over;
      board.classList.toggle('active-a', ti===0 && isActive);
      board.classList.toggle('active-b', ti===1 && isActive);
      board.classList.toggle('inactive', !isActive && !snap.over);
      const saboHere = mode==='swap' && swapTeam===ti && ti!==myTeam();
      board.classList.toggle('sabotage', saboHere);

      const nameIn=$("name"+ti);
      if(document.activeElement!==nameIn) nameIn.value=tm.name;

      const grid=$("grid"+ti); grid.innerHTML='';
      tm.tiles.forEach((L,idx)=>{
        const t=document.createElement('div'); t.className='tile'; t.textContent=L;
        if(tm.locked.includes(idx)) t.classList.add('locked');
        if(mode==='swap' && swapTeam===ti && swapSel===idx) t.classList.add('swap1');
        if(mode==='lock' && ti===myTeam() && wordSel.includes(idx)) t.classList.add('selected');
        if(mode==='swap' && ti!==swapTeam) t.classList.add('dim');
        if(mode==='lock' && ti!==myTeam()) t.classList.add('dim');

        const canDrag = mode==='swap' && swapTeam===ti && !tm.locked.includes(idx) && canAct();
        if(canDrag){
          t.classList.add('draggable'); t.setAttribute('draggable','true');
          t.addEventListener('dragstart',e=>{ dragFrom={team:ti,idx}; t.classList.add('dragging'); e.dataTransfer.effectAllowed='move'; });
          t.addEventListener('dragend',()=>{ t.classList.remove('dragging'); document.querySelectorAll('.tile.dropok').forEach(el=>el.classList.remove('dropok')); });
          t.addEventListener('dragover',e=>{ if(dragFrom&&dragFrom.team===ti&&!tm.locked.includes(idx)){ e.preventDefault(); t.classList.add('dropok'); } });
          t.addEventListener('dragleave',()=>t.classList.remove('dropok'));
          t.addEventListener('drop',e=>{ e.preventDefault(); t.classList.remove('dropok'); if(dragFrom&&dragFrom.team===ti) doSwap(ti,dragFrom.idx,idx); dragFrom=null; });
        }
        t.addEventListener('click',()=>onTileClick(ti,idx));
        grid.appendChild(t);
      });

      $("score"+ti).innerHTML=`<b>${tm.score}</b> points · ${tm.words.length} words`;
      const chips=$("chips"+ti);
      chips.innerHTML = tm.words.length? tm.words.map(w=>`<span class="chip">${esc(w.word)} <small>+${w.pts}</small></span>`).join('') : '<span class="empty">none yet</span>';

      // buttons
      const isMine = ti===myTeam(), myTurn=canAct();
      const swapBtn=$("swap"+ti), lockBtn=$("lock"+ti);
      swapBtn.textContent = snap.usedSwap ? '✓ Swapped' : (isMine?'🔀 Swap (build)':'🔀 Swap (sabotage)');
      swapBtn.disabled = snap.over || snap.usedSwap || !myTurn;
      swapBtn.style.opacity = swapBtn.disabled?.4:1;
      lockBtn.textContent = (isMine && snap.usedLock)?'✓ Locked':'🔒 Lock word';
      lockBtn.disabled = snap.over || !isMine || snap.usedLock || !myTurn;
      lockBtn.style.opacity = lockBtn.disabled?.4:1;

      // hint
      const h=$("hint"+ti);
      if(snap.over) h.textContent='';
      else if(mode==='swap' && swapTeam===ti) h.textContent = swapSel===null?'Drag a tile onto another to swap — or click two.':'Now pick the second tile.';
      else if(mode==='lock' && ti===myTeam()) h.textContent = wordSel.length===0?'Click the FIRST letter…':'Now click the LAST letter — any direction.';
      else if(!mode && isMine && myTurn){
        const left=[]; if(!snap.usedSwap)left.push('Swap'); if(!snap.usedLock)left.push('Lock');
        h.textContent = left.length?('Your turn — remaining: '+left.join(' + ')+'. Or End turn.'):'Both actions used — End turn.';
      } else h.textContent='';
    }
    // turnbar
    $("turnText").textContent = snap.over?'Game over':(snap.teams[snap.cur].name+"'s turn");
    $("turnDot").style.background = teamColor(snap.cur);
    $("roundChip").textContent = 'Round '+snap.round+' / '+snap.totalRounds;
    const et=$("endTurnBtn"); et.disabled=!canAct(); et.style.background=teamColor(snap.cur);
    renderTimer();
  }

  // turn banner on turn change
  let lastTurnKey=null;
  const CATS=["🐱","😺","😸","😹","😼","🐈"];
  function maybeBanner(){
    if(!snap) return;
    const key=snap.round+'-'+snap.turnInRound+'-'+snap.cur+'-'+snap.over;
    if(key!==lastTurnKey){
      lastTurnKey=key;
      if(!snap.over) showBanner(snap.cur);
    }
  }
  let _bt=null;
  function showBanner(ti){
    const b=$("turnBanner"); if(!b) return;
    const cat=CATS[Math.floor(Math.random()*CATS.length)];
    $("tbCat").textContent=cat; $("tbCat2").textContent=cat;
    $("tbText").textContent=snap.teams[ti].name+"'s turn!";
    b.classList.remove('teamA','teamB'); b.classList.add(ti===0?'teamA':'teamB');
    b.classList.remove('show'); void b.offsetWidth; b.classList.add('show');
    if(_bt) clearTimeout(_bt); _bt=setTimeout(()=>b.classList.remove('show'),1500);
  }

  function renderTimer(){
    const num=$("timerNum"), box=$("timer");
    if(!num||!box) return;
    num.textContent = snap&&snap.over?'—':Math.max(0,timeLeft);
    box.classList.toggle('low', !!snap && !snap.over && timeLeft<=3);
    maybeBanner();
  }

  function showResult(s,winner){
    let title, accent;
    const A=s.teams[0], B=s.teams[1];
    if(winner==='tie'){ title="🤝 It's a tie!"; accent='var(--win)'; }
    else { const w=winner===0?A:B; title=`🏆 ${esc(w.name)} wins!`; accent=teamColor(winner); }
    modal.innerHTML=`<h2 style="color:${accent}">${title}</h2>
      <p>After <b>${s.totalRounds} rounds</b>:<br>
      <span class="pill">${esc(A.name)} ${A.score} pts · ${A.words.length} words</span>
      <span class="pill">${esc(B.name)} ${B.score} pts · ${B.words.length} words</span></p>
      <button class="btn" style="background:${accent}" id="againBtn">Play again</button>`;
    overlay.classList.add('show');
    const again=$("againBtn"); if(again) again.addEventListener('click',()=>{ overlay.classList.remove('show'); socket.emit("newgame",{},()=>{}); });
  }

  function showHelp(){
    modal.innerHTML=`<h2 style="color:var(--ink);font-size:22px">How to play (online)</h2>
      <ul class="help">
        <li><b>Create</b> a room, share the code or the <b>invite link</b>. Your friend <b>joins</b> and picks the other team.</li>
        <li>Each board has 26 letters in a <b>5-column grid</b> of draggable tiles.</li>
        <li>On your turn: <b>up to 1 Swap AND 1 Lock</b>, any order. <b>Swap</b> = drag/click two tiles (your board builds, opponent's sabotages). <b>Lock</b> = click first & last tile of a straight line in <b>any of 8 directions</b>.</li>
        <li>Locked tiles <b>freeze</b>; tiles are reusable so words can overlap.</li>
        <li><b>10s-style timer</b> per turn (set when creating). Time out = turn passes, no penalty.</li>
        <li><b>Scoring:</b> each word = 1 + its length. Highest score after all rounds wins.</li>
      </ul>
      <button class="btn" style="margin-top:14px;background:var(--a)" id="helpClose">Got it</button>`;
    overlay.classList.add('show');
    const c=$("helpClose"); if(c) c.addEventListener('click',()=>overlay.classList.remove('show'));
  }

  // ----- initial lobby view -----
  // If arriving via an invite link (?room=CODE), default to Online so the join
  // form is visible and prefilled; otherwise default to Hotseat.
  if(params.get('room')){ setUiMode('online'); }
  else { setUiMode('hotseat'); }
})();
