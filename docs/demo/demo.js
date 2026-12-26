// CorvusZK + Agent Ledger simulated testnet sandbox. Client-side only. No wallets, no backend.
(function () {
  'use strict';

  var GENESIS = '0'.repeat(64);
  var DISCLAIMER = 'Simulated sandbox output. Engineering mapping for review, not legal certification or compliance accreditation. Unaudited. Not for real value. mainnet-not-supported.';

  var agents = [
    { id: 'treasury', name: 'Treasury Payout Agent', role: 'Treasury operations', perTx: 2500, daily: 10000, spent: 1800, frozen: false, lastNonce: null },
    { id: 'vendor', name: 'Vendor Settlement Agent', role: 'Vendor payouts', perTx: 800, daily: 4000, spent: 950, frozen: false, lastNonce: null },
    { id: 'fx', name: 'FX Rebalance Agent', role: 'Automated settlement', perTx: 5000, daily: 12000, spent: 0, frozen: false, lastNonce: null }
  ];
  var selectedId = 'treasury';
  var globalFrozen = false;
  var audit = [];
  var seq = 0;
  var nextAgent = 1;

  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var money = function (n) { return Number(n).toFixed(2); };
  var short = function (h) { return h ? h.slice(0, 10) + '…' + h.slice(-6) : ''; };

  function selected() {
    return agents.filter(function (a) { return a.id === selectedId; })[0] || agents[0];
  }

  function mappingFor(action) {
    if (action === 'KILL_SWITCH' || action === 'AGENT_FROZEN') {
      return { eu: 'Art. 12 record-keeping + human oversight event', nist: 'GOVERN / MANAGE incident control', aiuc: 'AIUC-1 emergency stop and operator control' };
    }
    if (action === 'LIMIT_CHANGE' || action === 'AGENT_CREATED') {
      return { eu: 'Art. 12 automatic recording of system changes', nist: 'MAP / GOVERN policy configuration', aiuc: 'AIUC-1 permission and limit administration' };
    }
    if (action === 'SPEND_APPROVED') {
      return { eu: 'Art. 12 automatic recording of events', nist: 'MEASURE / MANAGE transaction outcome', aiuc: 'AIUC-1 operational logging of agent actions' };
    }
    return { eu: 'Art. 12 automatic recording of refusals', nist: 'MEASURE / MANAGE policy refusal', aiuc: 'AIUC-1 blocked-action logging' };
  }

  function canonical(entry) {
    return JSON.stringify({
      seq: entry.seq,
      at: entry.at,
      action: entry.action,
      agentId: entry.agentId,
      agentName: entry.agentName,
      result: entry.result,
      code: entry.code,
      detail: entry.detail,
      amount: entry.amount,
      prevHash: entry.prevHash
    });
  }

  function hex(buf) {
    return Array.prototype.map.call(new Uint8Array(buf), function (b) {
      return ('0' + b.toString(16)).slice(-2);
    }).join('');
  }

  function sha256(text) {
    if (!(window.crypto && crypto.subtle && crypto.subtle.digest)) {
      return Promise.reject(new Error('SHA-256 needs a secure browser context'));
    }
    return crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)).then(hex);
  }

  function randomHex(bytes) {
    var arr = new Uint8Array(bytes);
    crypto.getRandomValues(arr);
    return hex(arr);
  }

  function appendAudit(fields) {
    var prevHash = audit.length ? audit[audit.length - 1].hash : GENESIS;
    var entry = {
      seq: ++seq,
      at: new Date().toISOString(),
      action: fields.action,
      agentId: fields.agentId || '',
      agentName: fields.agentName || '',
      result: fields.result,
      code: fields.code || '',
      detail: fields.detail || '',
      amount: fields.amount == null ? '' : money(fields.amount),
      prevHash: prevHash,
      hash: ''
    };
    return sha256(canonical(entry)).then(function (hash) {
      entry.hash = hash;
      audit.push(entry);
      renderAudit();
      return entry;
    });
  }

  function policyCheck(agent, amount) {
    if (globalFrozen || agent.frozen) return { ok: false, code: 'AGENT_FROZEN', detail: 'Kill switch is on. Spend is blocked.' };
    if (!(amount > 0)) return { ok: false, code: 'INVALID_AMOUNT', detail: 'Amount must be greater than zero.' };
    if (amount > agent.perTx) return { ok: false, code: 'SPEND_LIMIT_EXCEEDED', detail: 'Amount exceeds the per-transaction limit of ' + money(agent.perTx) + ' test XRP.' };
    if (agent.spent + amount > agent.daily) return { ok: false, code: 'SPEND_LIMIT_EXCEEDED', detail: 'Amount exceeds the remaining daily limit of ' + money(agent.daily - agent.spent) + ' test XRP.' };
    return { ok: true, code: 'POLICY_OK', detail: 'Amount is within per-tx and daily limits, and the agent is active.' };
  }

  function renderAgents() {
    $('agentGrid').innerHTML = agents.map(function (a) {
      var pct = a.daily > 0 ? Math.min(100, (a.spent / a.daily) * 100) : 0;
      var frozen = globalFrozen || a.frozen;
      return '<article class="agent-card' + (a.id === selectedId ? ' selected' : '') + '" data-id="' + esc(a.id) + '">' +
        '<h3>' + esc(a.name) + '</h3>' +
        '<p class="role">' + esc(a.role) + '</p>' +
        '<div class="status-row"><span class="pill ' + (frozen ? 'frozen' : 'active') + '">' + (frozen ? 'Frozen' : 'Active') + '</span>' +
        '<span class="muted small">' + money(a.spent) + ' / ' + money(a.daily) + ' daily</span></div>' +
        '<div class="bar" aria-hidden="true"><i style="width:' + pct + '%"></i></div>' +
        '<p class="spend-label">Daily spend progress</p>' +
        '<div class="agent-meta">' +
        '<label>Per-tx limit <input data-limit="perTx" data-id="' + esc(a.id) + '" type="number" min="1" step="1" value="' + esc(a.perTx) + '" /></label>' +
        '<label>Daily spend limit <input data-limit="daily" data-id="' + esc(a.id) + '" type="number" min="1" step="1" value="' + esc(a.daily) + '" /></label>' +
        '</div></article>';
    }).join('');
    var agent = selected();
    $('selectedLabel').textContent = agent
      ? 'Selected: ' + agent.name + ' · per-tx ' + money(agent.perTx) + ' · daily remaining ' + money(Math.max(0, agent.daily - agent.spent))
      : 'Select an agent above.';
    $('agentKillBtn').textContent = agent && agent.frozen ? 'Unfreeze selected agent' : 'Freeze selected agent';
    $('globalKillBtn').textContent = globalFrozen ? 'Global kill switch: on' : 'Global kill switch: off';
    $('globalKillBtn').classList.toggle('on', globalFrozen);
    updateCustomLive();
  }

  function renderAudit() {
    if (!audit.length) {
      $('auditLog').innerHTML = '<li class="muted">No actions yet. Run a scenario to append the first hash-chained entry.</li>';
      return;
    }
    $('auditLog').innerHTML = audit.map(function (e) {
      return '<li data-seq="' + e.seq + '"><div class="top"><span class="action">' + esc(e.action) + '</span>' +
        '<span class="' + (e.result === 'approved' ? 'ok' : e.result === 'refused' ? 'bad' : '') + '">' + esc(e.result) + (e.code ? ' · ' + esc(e.code) : '') + '</span></div>' +
        '<p class="meta">#' + e.seq + ' · ' + esc(e.at) + ' · ' + esc(e.agentName || 'system') + (e.amount !== '' ? ' · ' + esc(e.amount) + ' test XRP' : '') + '</p>' +
        '<p class="meta">' + esc(e.detail) + '</p>' +
        '<p class="hashes">prev ' + short(e.prevHash) + ' → ' + short(e.hash) + '</p></li>';
    }).join('');
  }

  function showResult(ok, title, rows) {
    var box = $('resultBox');
    box.hidden = false;
    box.className = 'result ' + (ok ? 'pass' : 'fail');
    box.innerHTML = '<h3>' + esc(title) + '</h3><dl>' + rows.map(function (r) {
      return '<dt>' + esc(r[0]) + '</dt><dd class="' + (r[2] || '') + '">' + esc(r[1]) + '</dd>';
    }).join('') + '</dl>';
  }

  function updateCustomLive() {
    var agent = selected();
    var amount = parseFloat($('customAmount').value);
    var check = policyCheck(agent, amount);
    var el = $('customLive');
    el.className = 'live-check ' + (check.ok ? 'ok' : 'bad');
    el.textContent = check.ok ? 'Live check: would approve. ' + check.detail : 'Live check: would refuse with ' + check.code + '. ' + check.detail;
  }

  function simulateApprove(agent, amount, nonce) {
    var proofHash = randomHex(32);
    var txHash = randomHex(32).toUpperCase();
    agent.spent = Math.round((agent.spent + amount) * 100) / 100;
    agent.lastNonce = nonce;
    return appendAudit({
      action: 'SPEND_APPROVED',
      agentId: agent.id,
      agentName: agent.name,
      result: 'approved',
      code: 'tesSUCCESS',
      detail: 'Simulated Midnight ZK proof verified. Simulated XRPL testnet EscrowFinish tesSUCCESS. Proof ' + proofHash + '. Tx ' + txHash + '.',
      amount: amount
    }).then(function () {
      renderAgents();
      showResult(true, 'Valid spend simulated', [
        ['Agent', agent.name],
        ['Amount', money(amount) + ' test XRP'],
        ['Midnight ZK proof', 'simulated verification passed'],
        ['Simulated proof hash', proofHash],
        ['XRPL testnet EscrowFinish', 'tesSUCCESS', 'ok'],
        ['Simulated tx hash', txHash],
        ['Daily spend', money(agent.spent) + ' / ' + money(agent.daily)]
      ]);
    });
  }

  function refuse(agent, action, code, detail, amount) {
    return appendAudit({
      action: action,
      agentId: agent.id,
      agentName: agent.name,
      result: 'refused',
      code: code,
      detail: detail,
      amount: amount
    }).then(function () {
      renderAgents();
      showResult(false, 'Spend blocked', [
        ['Agent', agent.name],
        ['Amount', amount == null ? '—' : money(amount) + ' test XRP'],
        ['Result', code, 'bad'],
        ['Detail', detail]
      ]);
    });
  }

  function runValid() {
    var agent = selected();
    var amount = Math.min(100, agent.perTx, Math.max(0, agent.daily - agent.spent));
    var check = policyCheck(agent, amount || 100);
    if (!check.ok) return refuse(agent, check.code === 'AGENT_FROZEN' ? 'AGENT_FROZEN' : 'SPEND_REFUSED', check.code, check.detail, amount || 100);
    return simulateApprove(agent, amount, randomHex(8));
  }

  function runOverspend() {
    var agent = selected();
    var amount = Math.max(agent.perTx, agent.daily - agent.spent) + 25;
    var check = policyCheck(agent, amount);
    if (check.code === 'AGENT_FROZEN') return refuse(agent, 'AGENT_FROZEN', 'AGENT_FROZEN', check.detail, amount);
    return refuse(agent, 'SPEND_REFUSED', 'SPEND_LIMIT_EXCEEDED', check.detail || ('Amount ' + money(amount) + ' exceeds policy limits.'), amount);
  }

  function runReplay() {
    var agent = selected();
    var check = policyCheck(agent, 50);
    if (check.code === 'AGENT_FROZEN') return refuse(agent, 'AGENT_FROZEN', 'AGENT_FROZEN', check.detail, 50);
    if (!agent.lastNonce) {
      return refuse(agent, 'SPEND_REFUSED', 'REPLAY_REJECTED', 'No prior approved nonce exists yet. Run Valid Spend first, then Replay reuses that nonce and is rejected.', 50);
    }
    return refuse(agent, 'SPEND_REFUSED', 'REPLAY_REJECTED', 'Nonce ' + agent.lastNonce + ' was already consumed by an earlier simulated approval.', 50);
  }

  function runExpiry() {
    var agent = selected();
    var check = policyCheck(agent, 50);
    if (check.code === 'AGENT_FROZEN') return refuse(agent, 'AGENT_FROZEN', 'AGENT_FROZEN', check.detail, 50);
    return refuse(agent, 'SPEND_REFUSED', 'CHAIN_TIME_EXPIRED', 'Simulated chain time is past the one-day proof window. The spend is refused before any escrow release.', 50);
  }

  function runCustom(ev) {
    ev.preventDefault();
    var agent = selected();
    var amount = parseFloat($('customAmount').value);
    var check = policyCheck(agent, amount);
    if (!check.ok) {
      var action = check.code === 'AGENT_FROZEN' ? 'AGENT_FROZEN' : 'SPEND_REFUSED';
      return refuse(agent, action, check.code, check.detail, amount);
    }
    return simulateApprove(agent, amount, randomHex(8));
  }

  function download(filename, text, type) {
    var blob = new Blob([text], { type: type });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function reportPayload() {
    return {
      disclaimer: DISCLAIMER,
      generatedAt: new Date().toISOString(),
      sandbox: 'corvuszk.com/demo simulated testnet sandbox',
      mappingsNote: 'EU AI Act Art. 12, NIST AI RMF, and AIUC-1 fields are engineering mappings for review.',
      globalFrozen: globalFrozen,
      agents: agents.map(function (a) {
        return { id: a.id, name: a.name, role: a.role, perTx: a.perTx, daily: a.daily, spent: a.spent, frozen: a.frozen || globalFrozen };
      }),
      audit: audit.map(function (e) {
        var map = mappingFor(e.action);
        return {
          seq: e.seq, at: e.at, action: e.action, agentId: e.agentId, agentName: e.agentName,
          result: e.result, code: e.code, detail: e.detail, amount: e.amount,
          prevHash: e.prevHash, hash: e.hash,
          euAiActArt12: map.eu, nistAiRmf: map.nist, aiuc1: map.aiuc,
          disclaimer: DISCLAIMER
        };
      })
    };
  }

  function csvEscape(v) {
    var s = String(v == null ? '' : v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  $('agentGrid').addEventListener('click', function (ev) {
    var card = ev.target.closest('.agent-card');
    if (!card || ev.target.matches('input')) return;
    selectedId = card.getAttribute('data-id');
    renderAgents();
  });

  $('agentGrid').addEventListener('change', function (ev) {
    var input = ev.target;
    if (!input.matches('input[data-limit]')) return;
    var agent = agents.filter(function (a) { return a.id === input.getAttribute('data-id'); })[0];
    if (!agent) return;
    var field = input.getAttribute('data-limit');
    var next = parseFloat(input.value);
    if (!(next > 0)) { renderAgents(); return; }
    var prev = agent[field];
    agent[field] = next;
    selectedId = agent.id;
    appendAudit({
      action: 'LIMIT_CHANGE',
      agentId: agent.id,
      agentName: agent.name,
      result: 'recorded',
      code: field === 'perTx' ? 'PER_TX_LIMIT_UPDATED' : 'DAILY_LIMIT_UPDATED',
      detail: (field === 'perTx' ? 'Per-tx' : 'Daily') + ' limit changed from ' + money(prev) + ' to ' + money(next) + ' test XRP.'
    }).then(renderAgents);
  });

  $('addAgentForm').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var name = $('newName').value.trim();
    var perTx = parseFloat($('newPerTx').value);
    var daily = parseFloat($('newDaily').value);
    if (!name || !(perTx > 0) || !(daily > 0)) return;
    var agent = { id: 'custom-' + (nextAgent++), name: name, role: 'Added in this sandbox session', perTx: perTx, daily: daily, spent: 0, frozen: false, lastNonce: null };
    agents.push(agent);
    selectedId = agent.id;
    $('addAgentForm').reset();
    $('newPerTx').value = '500';
    $('newDaily').value = '2000';
    appendAudit({
      action: 'AGENT_CREATED',
      agentId: agent.id,
      agentName: agent.name,
      result: 'recorded',
      code: 'DEMO_AGENT_ADDED',
      detail: 'Demo agent created with per-tx ' + money(perTx) + ' and daily ' + money(daily) + ' test XRP.'
    }).then(renderAgents);
  });

  document.querySelectorAll('[data-scenario]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var kind = btn.getAttribute('data-scenario');
      if (kind === 'valid') runValid();
      if (kind === 'overspend') runOverspend();
      if (kind === 'replay') runReplay();
      if (kind === 'expiry') runExpiry();
    });
  });

  $('customForm').addEventListener('submit', runCustom);
  $('customAmount').addEventListener('input', updateCustomLive);

  $('agentKillBtn').addEventListener('click', function () {
    var agent = selected();
    agent.frozen = !agent.frozen;
    appendAudit({
      action: 'KILL_SWITCH',
      agentId: agent.id,
      agentName: agent.name,
      result: 'recorded',
      code: agent.frozen ? 'AGENT_FROZEN' : 'AGENT_UNFROZEN',
      detail: agent.frozen ? 'Per-agent kill switch froze this agent.' : 'Per-agent kill switch restored this agent.'
    }).then(renderAgents);
  });

  $('globalKillBtn').addEventListener('click', function () {
    globalFrozen = !globalFrozen;
    appendAudit({
      action: 'KILL_SWITCH',
      agentId: '',
      agentName: 'all agents',
      result: 'recorded',
      code: globalFrozen ? 'GLOBAL_FROZEN' : 'GLOBAL_UNFROZEN',
      detail: globalFrozen ? 'Global kill switch froze every agent.' : 'Global kill switch restored agent spend, subject to each agent’s own freeze state.'
    }).then(renderAgents);
  });

  $('auditLog').addEventListener('click', function (ev) {
    var li = ev.target.closest('li[data-seq]');
    if (!li) return;
    var entry = audit.filter(function (e) { return String(e.seq) === li.getAttribute('data-seq'); })[0];
    if (!entry) return;
    Array.prototype.forEach.call($('auditLog').children, function (node) { node.classList.remove('selected'); });
    li.classList.add('selected');
    var map = mappingFor(entry.action);
    $('inspectBox').hidden = false;
    $('inspectBox').innerHTML = '<h3>Inspect entry #' + entry.seq + '</h3>' +
      '<p class="muted small">Engineering mapping for review, not legal certification.</p>' +
      '<pre>' + esc(JSON.stringify({
        seq: entry.seq, at: entry.at, action: entry.action, agent: entry.agentName,
        result: entry.result, code: entry.code, detail: entry.detail, amount: entry.amount,
        prevHash: entry.prevHash, hash: entry.hash,
        euAiActArt12: map.eu, nistAiRmf: map.nist, aiuc1: map.aiuc
      }, null, 2)) + '</pre>';
  });

  $('verifyBtn').addEventListener('click', function () {
    var out = $('verifyOut');
    if (!audit.length) {
      out.className = 'verify-out';
      out.textContent = 'No entries yet. The empty chain starts at genesis ' + GENESIS + '.';
      return;
    }
    var prev = GENESIS;
    var i = 0;
    function next() {
      if (i >= audit.length) {
        out.className = 'verify-out ok';
        out.textContent = 'Chain intact. Recomputed ' + audit.length + ' SHA-256 entries from genesis. Last hash ' + short(audit[audit.length - 1].hash) + '.';
        return;
      }
      var entry = audit[i];
      if (entry.prevHash !== prev) {
        out.className = 'verify-out bad';
        out.textContent = 'Chain broken at entry #' + entry.seq + ': prevHash does not match the previous hash.';
        return;
      }
      sha256(canonical(entry)).then(function (hash) {
        if (hash !== entry.hash) {
          out.className = 'verify-out bad';
          out.textContent = 'Chain broken at entry #' + entry.seq + ': recomputed hash does not match.';
          return;
        }
        prev = entry.hash;
        i++;
        next();
      }).catch(function (err) {
        out.className = 'verify-out bad';
        out.textContent = err.message;
      });
    }
    next();
  });

  $('jsonBtn').addEventListener('click', function () {
    download('corvuszk-agent-ledger-sandbox-report.json', JSON.stringify(reportPayload(), null, 2), 'application/json');
  });

  $('csvBtn').addEventListener('click', function () {
    var rows = [['seq', 'at', 'action', 'agent', 'result', 'code', 'amount', 'detail', 'prevHash', 'hash', 'eu_ai_act_art_12', 'nist_ai_rmf', 'aiuc_1', 'disclaimer']];
    reportPayload().audit.forEach(function (e) {
      rows.push([e.seq, e.at, e.action, e.agentName, e.result, e.code, e.amount, e.detail, e.prevHash, e.hash, e.euAiActArt12, e.nistAiRmf, e.aiuc1, e.disclaimer]);
    });
    download('corvuszk-agent-ledger-sandbox-report.csv', rows.map(function (r) { return r.map(csvEscape).join(','); }).join('\n'), 'text/csv');
  });

  appendAudit({
    action: 'SANDBOX_READY',
    agentId: '',
    agentName: 'system',
    result: 'recorded',
    code: 'SIMULATED_TESTNET',
    detail: 'Sandbox started with three pre-loaded demo agents. Simulated testnet data only.'
  }).then(function () {
    renderAgents();
    renderAudit();
  });
})();
