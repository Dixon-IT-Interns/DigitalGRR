/**
 * ============================================================================
 * PADGET ELECTRONICS - DIGITAL GRR – VISUAL INSPECTION SYSTEM
 * Modular Vanilla ES6+ Controller (Multi-File & Standalone Ready)
 * ============================================================================
 */

(function () {
  'use strict';

  const CONFIG = {
    TOTAL_SAMPLES: 30,
    REQUIRED_OK: 15,
    REQUIRED_NG: 15,
    TRIAL_TIME_SEC: 30,
    PASS_ACCURACY_PCT: 80.0,
    STORAGE_KEYS: {
      MASTER_BANK: 'grr_v1_master_reference_bank',
      REPORTS: 'grr_v1_assessment_reports',
      ACTIVE_SESSION: 'grr_v1_active_operator_session',
      ADMIN_CREDS: 'grr_v1_admin_credentials',
      ADMIN_SESSION: 'grr_v2_admin_tab_session',
      ADMIN_SETUP_COMPLETED: 'grr_v2_admin_setup_completed',
      TAB_ID: 'grr_v2_tab_id'
    }
  };

  /**
   * Encapsulated Master Reference Vault (Answer Key Isolation)
   */
  let samples = [], reports = [], adminUser = '';
  let tabIsolationChannel = null;
  async function isolateClonedTabState() {
    if (typeof BroadcastChannel === 'undefined') return;

    let tabId = sessionStorage.getItem(CONFIG.STORAGE_KEYS.TAB_ID);
    if (!tabId) {
      tabId = createTabId();
      sessionStorage.setItem(CONFIG.STORAGE_KEYS.TAB_ID, tabId);
    }

    let checking = true;
    let duplicate = false;
    tabIsolationChannel = new BroadcastChannel('grr-tab-isolation');
    const channel = tabIsolationChannel;
    channel.onmessage = ({ data }) => {
      if (data?.type === 'probe' && data.id === tabId) {
        channel.postMessage({ type: 'active', id: tabId });
      } else if (data?.type === 'active' && data.id === tabId && checking) {
        duplicate = true;
      }
    };
    channel.postMessage({ type: 'probe', id: tabId });
    await new Promise(resolve => setTimeout(resolve, 200));
    checking = false;

    if (duplicate) {
      sessionStorage.removeItem(CONFIG.STORAGE_KEYS.ADMIN_SESSION);
      sessionStorage.removeItem(CONFIG.STORAGE_KEYS.ADMIN_SETUP_COMPLETED);
      sessionStorage.removeItem(CONFIG.STORAGE_KEYS.ACTIVE_SESSION);
      tabId = createTabId();
      sessionStorage.setItem(CONFIG.STORAGE_KEYS.TAB_ID, tabId);
    }
  }

  function createTabId() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  }

  async function api(path, method='GET', body) {
    const headers = {'Content-Type':'application/json'};
    const adminSession = sessionStorage.getItem(CONFIG.STORAGE_KEYS.ADMIN_SESSION);
    if (adminSession) headers['X-Admin-Session'] = adminSession;
    const response = await fetch('/api/'+path, {method, headers, ...(body === undefined ? {} : {body:JSON.stringify(body)})});
    if (!response.ok) throw new Error('Server request failed: '+response.status);
    const text = await response.text(); return text ? JSON.parse(text) : null;
  }
  async function refresh() { await api('status'); samples=await api('samples'); }
  async function adminRefresh() { reports=await api('admin/reports'); }
  const ReferenceVault = {
    isConfigured:()=>samples.length===30,
    getOperatorSamples:()=>samples.map(s=>({...s})),
    async saveToStorage(items){await api('admin/bank','PUT',items); await refresh(); await adminRefresh();}
  };
  /* ==================== APPLICATION STATE ==================== */
  function createEmptyAdminDraftSlots() {
    return Array.from({ length: CONFIG.TOTAL_SAMPLES }, (_, i) => ({
      sampleId: i + 1,
      imageData: '',
      standard: i < 15 ? 'OK' : 'NG',
      ngDescription: ''
    }));
  }
  let adminDraftSlots = createEmptyAdminDraftSlots();

  let activeSession = null;
  let timerInterval = null;
  let remainingSeconds = CONFIG.TRIAL_TIME_SEC;
  let itemStartTimestamp = 0;
  let isTransitionLocked = false;
  let currentViewedReport = null;

  let isAdminAuthenticated = false;
  let pendingAdminTarget = 'admin-setup';

  /* ==================== NAVIGATION & VIEWS ==================== */
  function showOnlySection(sectionId) {
    document.querySelectorAll('.view-section').forEach(sec => sec.classList.remove('active'));
    const target = document.getElementById(sectionId);
    if (target) target.classList.add('active');
  }

  async function switchTab(tabName) {
    if (activeSession && activeSession.status === 'IN_PROGRESS') {
      alert('Navigation is locked while an active Operator Assessment trial is in progress.');
      return;
    }

    document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));

    if (tabName === 'operator' || tabName === 'operator-login') {
      if (isAdminAuthenticated) {
        try {
          await endAdminSession();
        } catch (e) {
          alert('Unable to close the admin session: ' + e.message);
          return;
        }
      }
      const opNav = document.getElementById('nav-operator');
      if (opNav) opNav.classList.add('active');
      updateLoginReadinessUI();
      checkForInterruptedSession();
      showOnlySection('view-login');
    } else if (tabName === 'admin-setup' || tabName === 'admin-reports') {
      const adminNav = document.getElementById(`nav-${tabName}`);
      if (adminNav) adminNav.classList.add('active');
      pendingAdminTarget = tabName;
      try {
        await endAdminSession();
        await refresh();
      } catch (e) {
        alert('Unable to prepare admin login: ' + e.message);
        return;
      }
      openAdminAuthGate();
    }
  }

  async function endAdminSession() {
    if (sessionStorage.getItem(CONFIG.STORAGE_KEYS.ADMIN_SESSION)) {
      await api('admin/logout', 'POST');
      sessionStorage.removeItem(CONFIG.STORAGE_KEYS.ADMIN_SESSION);
    }
    isAdminAuthenticated = false;
    adminUser = '';
    reports = [];
    adminDraftSlots = createEmptyAdminDraftSlots();
  }

  async function openAuthenticatedAdminPage(tabName) {
    try {
      await adminRefresh();
    } catch (e) {
      isAdminAuthenticated = false;
      openAdminAuthGate();
      return;
    }

    if (tabName === 'admin-setup') {
      showReferenceWorkspace();
      try {
        await loadMasterReferenceBank();
      } catch (e) {
        showSetupFeedback('Unable to load reference images: ' + e.message, true);
      }
      showOnlySection('view-admin-setup');
    } else {
      renderAdminReportsTable();
      showOnlySection('view-admin-reports');
    }
  }

  function updateLoginReadinessUI() {
    const ready = ReferenceVault.isConfigured();
    const warnEl = document.getElementById('loginSystemWarning');
    const startBtn = document.getElementById('btnStartLogin');

    if (warnEl) warnEl.style.display = ready ? 'none' : 'block';
    if (startBtn) startBtn.disabled = !ready;
  }

  /* ==================== ADMIN CREDENTIALS & AUTHENTICATION ==================== */
  function getStoredAdminCredentials(){return adminUser ? {username:adminUser} : null;}

  function openAdminAuthGate() {
    const setupBox = document.getElementById('adminFirstSetupBox');
    const loginBox = document.getElementById('adminLoginBox');
    const titleEl = document.getElementById('adminAuthTitle');

    document.getElementById('initAdminError').style.display = 'none';
    document.getElementById('loginAdminError').style.display = 'none';

    const setupCompleted = sessionStorage.getItem(CONFIG.STORAGE_KEYS.ADMIN_SETUP_COMPLETED) === 'true';
    if (!setupCompleted) {
      titleEl.textContent = 'Create Admin Account';
      setupBox.style.display = 'block';
      loginBox.style.display = 'none';
    } else {
      titleEl.textContent = 'Admin Login';
      setupBox.style.display = 'none';
      loginBox.style.display = 'block';
      document.getElementById('loginAdminUser').value = '';
      document.getElementById('loginAdminPass').value = '';
    }
    showOnlySection('view-admin-auth');
  }

  async function handleAdminInitialSetup(event) {
    event.preventDefault();
    const username = document.getElementById('initAdminUser').value.trim();
    const password = document.getElementById('initAdminPass').value;
    const err = document.getElementById('initAdminError');
    try {
      if (password.length < 8 || password !== document.getElementById('initAdminPassConfirm').value) {
        throw new Error('Use matching passwords of at least 8 characters');
      }
      const session = await api('admin/setup', 'POST', { username, password });
      sessionStorage.setItem(CONFIG.STORAGE_KEYS.ADMIN_SETUP_COMPLETED, 'true');
      sessionStorage.setItem(CONFIG.STORAGE_KEYS.ADMIN_SESSION, session.token);
      adminUser = session.username;
      isAdminAuthenticated = true;
      await openAuthenticatedAdminPage(pendingAdminTarget);
    } catch (e) {
      err.textContent = e.message.includes('401')
        ? 'Username already exists, or password is incorrect. Check the credentials or choose a new username.'
        : e.message;
      err.style.display = 'block';
    }
  }

  async function handleAdminLogin(event) {
    event.preventDefault();
    const username = document.getElementById('loginAdminUser').value.trim();
    const password = document.getElementById('loginAdminPass').value;
    try {
      const session = await api('admin/login', 'POST', { username, password });
      sessionStorage.setItem(CONFIG.STORAGE_KEYS.ADMIN_SETUP_COMPLETED, 'true');
      sessionStorage.setItem(CONFIG.STORAGE_KEYS.ADMIN_SESSION, session.token);
      adminUser = session.username;
      isAdminAuthenticated = true;
      await openAuthenticatedAdminPage(pendingAdminTarget);
    } catch (e) {
      const err = document.getElementById('loginAdminError');
      err.textContent = 'Login failed: ' + e.message;
      err.style.display = 'block';
    }
  }

  async function lockAdminSession() {
    try { await api('admin/logout', 'POST'); } catch (e) { alert(e.message); return; }
    sessionStorage.removeItem(CONFIG.STORAGE_KEYS.ADMIN_SESSION);
    isAdminAuthenticated = false;
    reports = [];
    adminDraftSlots = createEmptyAdminDraftSlots();
    showReferenceWorkspace();
    switchTab('operator');
  }

  function toggleCredentialUpdatePanel() {
    const panel = document.getElementById('adminCredUpdatePanel');
    const feedback = document.getElementById('updCredFeedback');
    if (panel.style.display !== 'none') {
      showReferenceWorkspace();
      return;
    }

    const creds = getStoredAdminCredentials();
    feedback.textContent = '';
    document.getElementById('updCurrPass').value = '';
    document.getElementById('updNewUser').value = creds ? creds.username : '';
    document.getElementById('updNewPass').value = '';
    showAdminWorkspace('credentials');
  }

  function showAdminWorkspace(activeWorkspace) {
    document.getElementById('referenceWorkspace').style.display = activeWorkspace === 'reference' ? 'block' : 'none';
    document.getElementById('adminCredUpdatePanel').style.display = activeWorkspace === 'credentials' ? 'block' : 'none';
  }

  function showReferenceWorkspace() {
    showAdminWorkspace('reference');
    document.getElementById('updCurrPass').value = '';
    document.getElementById('updNewPass').value = '';
  }

  async function handleAdminUpdateCredentials(event){event.preventDefault();const currentPassword=document.getElementById('updCurrPass').value,username=document.getElementById('updNewUser').value.trim(),password=document.getElementById('updNewPass').value;const feedback=document.getElementById('updCredFeedback');try{await api('admin/credentials','POST',{currentPassword,username,password});adminUser=username;feedback.textContent='Credentials updated successfully';}catch(e){feedback.textContent=e.message;}}

  function setNavLocked(locked) {
    document.querySelectorAll('.nav-btn').forEach(btn => {
      btn.disabled = locked;
    });
  }

  /* ==================== FISHER-YATES SHUFFLE ==================== */
  function shuffleSamples(array) {
    const copy = [...array];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  /* ==================== SESSION PERSISTENCE & RECOVERY ==================== */
  function saveActiveSessionState() {
    if (activeSession) {
      sessionStorage.setItem(CONFIG.STORAGE_KEYS.ACTIVE_SESSION, JSON.stringify(activeSession));
    }
  }

  function clearActiveSessionState() {
    sessionStorage.removeItem(CONFIG.STORAGE_KEYS.ACTIVE_SESSION);
  }

  function checkForInterruptedSession() {
    const banner = document.getElementById('resumeSessionBanner');
    try {
      const raw = sessionStorage.getItem(CONFIG.STORAGE_KEYS.ACTIVE_SESSION);
      if (!raw) {
        banner.style.display = 'none';
        return;
      }
      const saved = JSON.parse(raw);
      if (saved && saved.status === 'IN_PROGRESS' && ReferenceVault.isConfigured()) {
        document.getElementById('resumeSessionText').textContent =
          `Operator: ${saved.operatorName} (${saved.operatorId}) — Trial ${saved.currentTrial}, Sample ${saved.currentIndex + 1} of ${CONFIG.TOTAL_SAMPLES}`;
        banner.style.display = 'block';
      } else {
        banner.style.display = 'none';
      }
    } catch {
      banner.style.display = 'none';
    }
  }

  function resumeInterruptedSession() {
    try {
      const raw = sessionStorage.getItem(CONFIG.STORAGE_KEYS.ACTIVE_SESSION);
      if (!raw) return;
      activeSession = JSON.parse(raw);
      setNavLocked(true);
      showOnlySection('view-assessment');
      loadCurrentSampleItem();
    } catch (e) {
      alert('Unable to restore previous session. Starting a new session.');
      discardInterruptedSession();
    }
  }

  function discardInterruptedSession() {
    clearActiveSessionState();
    activeSession = null;
    document.getElementById('resumeSessionBanner').style.display = 'none';
  }

  /* ==================== OPERATOR LOGIN & ASSESSMENT FLOW ==================== */
  function handleOperatorLogin(event) {
    event.preventDefault();
    if (!ReferenceVault.isConfigured()) {
      alert('Master Reference Bank is not configured yet.');
      return;
    }

    const name = document.getElementById('opName').value.trim();
    const empId = document.getElementById('opId').value.trim().toUpperCase();
    if (!name || !empId) return;

    const baseSamples = ReferenceVault.getOperatorSamples();

    activeSession = {
      sessionId: crypto.randomUUID(),
      operatorName: name,
      operatorId: empId,
      status: 'READY',
      currentTrial: 1,
      currentIndex: 0,
      trial1Sequence: baseSamples,
      trial2Sequence: shuffleSamples(baseSamples),
      trial1Responses: [],
      trial2Responses: []
    };

    document.getElementById('instrOperatorTag').textContent = `${name} (${empId})`;
    showOnlySection('view-instructions');
  }

  function cancelToLogin() {
    activeSession = null;
    setNavLocked(false);
    showOnlySection('view-login');
  }

  function beginTrial(trialNumber) {
    if (!activeSession) return;
    activeSession.status = 'IN_PROGRESS';
    activeSession.currentTrial = trialNumber;
    activeSession.currentIndex = 0;

    if (trialNumber === 2) {
      activeSession.trial2Sequence = shuffleSamples(ReferenceVault.getOperatorSamples());
    }

    saveActiveSessionState();
    setNavLocked(true);
    showOnlySection('view-assessment');
    loadCurrentSampleItem();
  }

  function resetDecisionUIForNewSample() {
    isTransitionLocked = false;
    document.getElementById('btnDecisionOK').disabled = false;
    document.getElementById('btnDecisionNG').disabled = false;
    document.getElementById('decisionButtonsContainer').style.display = 'grid';

    const drawer = document.getElementById('ngRemarkDrawer');
    const descInput = document.getElementById('operatorNgDescInput');
    drawer.style.display = 'none';
    descInput.value = '';
    descInput.disabled = false;
    document.getElementById('btnConfirmNg').disabled = false;
    document.getElementById('btnSkipNgDesc').disabled = false;
    document.getElementById('btnCancelNg').disabled = false;
  }

  function openNgRemarkDrawer() {
    if (!activeSession || isTransitionLocked) return;
    document.getElementById('decisionButtonsContainer').style.display = 'none';
    const drawer = document.getElementById('ngRemarkDrawer');
    const descInput = document.getElementById('operatorNgDescInput');
    descInput.value = '';
    drawer.style.display = 'block';
    descInput.focus();
  }

  function cancelNgRemarkDrawer() {
    if (!activeSession || isTransitionLocked) return;
    document.getElementById('ngRemarkDrawer').style.display = 'none';
    document.getElementById('operatorNgDescInput').value = '';
    document.getElementById('decisionButtonsContainer').style.display = 'grid';
  }

  function confirmNgDecision(skipDesc = false) {
    const rawDesc = skipDesc ? '' : document.getElementById('operatorNgDescInput').value.trim();
    submitSampleDecision('NG', rawDesc);
  }

  function loadCurrentSampleItem() {
    stopItemTimer();
    resetDecisionUIForNewSample();

    const trialNum = activeSession.currentTrial;
    const idx = activeSession.currentIndex;
    const seq = trialNum === 1 ? activeSession.trial1Sequence : activeSession.trial2Sequence;
    const sample = seq[idx];

    document.getElementById('hudOperatorName').textContent = activeSession.operatorName;
    document.getElementById('hudOperatorId').textContent = activeSession.operatorId;
    document.getElementById('hudTrialLabel').textContent = `Trial ${trialNum} of 2`;
    document.getElementById('hudProgressText').textContent = `Sample ${idx + 1} / ${CONFIG.TOTAL_SAMPLES}`;

    const pct = (idx / CONFIG.TOTAL_SAMPLES) * 100;
    document.getElementById('trialProgressBar').style.width = `${pct}%`;

    const stageBox = document.getElementById('inspectionStageBox');
    const toggleZoomBtn = document.getElementById('btnToggleActualSize');
    if (stageBox) stageBox.classList.remove('actual-size-mode');
    if (toggleZoomBtn) toggleZoomBtn.textContent = '100% Native Pixel Size';

    const imgEl = document.getElementById('assessmentSampleImg');
    const resEl = document.getElementById('assessmentImgResolution');
    imgEl.onload = () => {
      if (resEl && imgEl.naturalWidth) {
        resEl.textContent = `Resolution: ${imgEl.naturalWidth} × ${imgEl.naturalHeight} px`;
      }
    };
    imgEl.src = sample.imageData;
    document.getElementById('assessmentSampleCaption').textContent =
      `Trial ${trialNum} — Inspection Item ${idx + 1} of ${CONFIG.TOTAL_SAMPLES}`;

    startItemTimer();
  }

  function startItemTimer() {
    remainingSeconds = CONFIG.TRIAL_TIME_SEC;
    itemStartTimestamp = performance.now();
    updateTimerDisplay();

    timerInterval = setInterval(() => {
      const elapsedSec = (performance.now() - itemStartTimestamp) / 1000;
      remainingSeconds = Math.max(0, CONFIG.TRIAL_TIME_SEC - elapsedSec);
      updateTimerDisplay();

      if (remainingSeconds <= 0) {
        stopItemTimer();
        const drawerOpen = document.getElementById('ngRemarkDrawer').style.display !== 'none';
        if (drawerOpen) {
          const typedDesc = document.getElementById('operatorNgDescInput').value.trim();
          submitSampleDecision('NG', typedDesc);
        } else {
          submitSampleDecision('UNANSWERED', '');
        }
      }
    }, 100);
  }

  function stopItemTimer() {
    if (timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
    }
  }

  function updateTimerDisplay() {
    const el = document.getElementById('hudTimer');
    const displaySec = Math.ceil(remainingSeconds);
    el.textContent = `${String(displaySec).padStart(2, '0')}s`;
    if (displaySec <= 5) {
      el.classList.add('urgent');
    } else {
      el.classList.remove('urgent');
    }
  }

  function submitSampleDecision(decision, ngDescription = '') {
    if (!activeSession || isTransitionLocked) return;
    isTransitionLocked = true;
    stopItemTimer();

    document.getElementById('btnDecisionOK').disabled = true;
    document.getElementById('btnDecisionNG').disabled = true;
    document.getElementById('btnConfirmNg').disabled = true;
    document.getElementById('btnSkipNgDesc').disabled = true;
    document.getElementById('btnCancelNg').disabled = true;
    document.getElementById('operatorNgDescInput').disabled = true;

    const elapsed = Math.min(CONFIG.TRIAL_TIME_SEC, (performance.now() - itemStartTimestamp) / 1000);
    const timeTaken = decision === 'UNANSWERED' ? CONFIG.TRIAL_TIME_SEC : Math.max(0.2, elapsed);

    const trialNum = activeSession.currentTrial;
    const idx = activeSession.currentIndex;
    const seq = trialNum === 1 ? activeSession.trial1Sequence : activeSession.trial2Sequence;
    const currentSample = seq[idx];

    const record = {
      sampleId: currentSample.sampleId,
      sampleLabel: currentSample.label,
      presentationOrder: idx + 1,
      answer: decision,
      ngDescription: decision === 'NG' ? (ngDescription || '').trim() : '',
      timeTakenSec: Number(timeTaken.toFixed(1))
    };

    if (trialNum === 1) {
      activeSession.trial1Responses.push(record);
    } else {
      activeSession.trial2Responses.push(record);
    }

    activeSession.currentIndex++;
    saveActiveSessionState();

    if (activeSession.currentIndex < CONFIG.TOTAL_SAMPLES) {
      setTimeout(() => loadCurrentSampleItem(), 120);
    } else {
      document.getElementById('trialProgressBar').style.width = '100%';
      if (trialNum === 1) {
        activeSession.status = 'TRIAL_1_DONE';
        saveActiveSessionState();
        setTimeout(() => showOnlySection('view-trial-complete'), 180);
      } else {
        completeFullAssessment();
      }
    }
  }

  async function completeFullAssessment(){try{const result=await api('assessments','POST',activeSession);clearActiveSessionState();activeSession=null;setNavLocked(false);renderOperatorResult(result);showOnlySection('view-report');}catch(e){if(confirm('Report submission failed: '+e.message+'. Retry?'))completeFullAssessment();}}

  function getStoredReports(){return reports;}

  function renderOperatorResult(result) {
    currentViewedReport = null;
    document.getElementById('reportViewTitle').textContent = 'Assessment Result';
    document.getElementById('reportAdminDetails').style.display = 'none';
    document.getElementById('reportExportControls').style.display = 'none';
    const isPass = result.verdict === 'PASS';
    const banner = document.getElementById('reportVerdictBanner');
    banner.className = 'verdict-banner ' + (isPass ? 'verdict-pass' : 'verdict-fail');
    document.getElementById('repVerdictBadge').textContent = `Result: ${result.verdict}`;
  }

  function renderIndividualReport(report) {
    currentViewedReport = report;
    document.getElementById('reportViewTitle').textContent = 'Individual GRR Evaluation Report';
    document.getElementById('reportAdminDetails').style.display = 'block';
    document.getElementById('reportExportControls').style.display = 'flex';
    const isPass = report.overall.verdict === 'PASS';

    const banner = document.getElementById('reportVerdictBanner');
    banner.className = 'verdict-banner ' + (isPass ? 'verdict-pass' : 'verdict-fail');
    document.getElementById('repVerdictBadge').textContent = `Result: ${report.overall.verdict}`;

    document.getElementById('repOpName').textContent = report.operatorName;
    document.getElementById('repOpId').textContent = report.operatorId;
    document.getElementById('repDateTime').textContent = new Date(report.completedAt).toLocaleString();

    document.getElementById('repT1Correct').textContent = `${report.trial1.correct} / ${CONFIG.TOTAL_SAMPLES}`;
    document.getElementById('repT2Correct').textContent = `${report.trial2.correct} / ${CONFIG.TOTAL_SAMPLES}`;
    document.getElementById('repT1Wrong').textContent = report.trial1.wrong;
    document.getElementById('repT2Wrong').textContent = report.trial2.wrong;
    document.getElementById('repT1Unanswered').textContent = report.trial1.unanswered;
    document.getElementById('repT2Unanswered').textContent = report.trial2.unanswered;
    document.getElementById('repT1Acc').textContent = `${report.trial1.accuracy.toFixed(1)}%`;
    document.getElementById('repT2Acc').textContent = `${report.trial2.accuracy.toFixed(1)}%`;
    document.getElementById('repT1AvgTime').textContent = `${report.trial1.avgTime.toFixed(1)}s`;
    document.getElementById('repT2AvgTime').textContent = `${report.trial2.avgTime.toFixed(1)}s`;

    document.getElementById('repTotalInspected').textContent = report.overall.totalInspected;
    document.getElementById('repTotalCorrect').textContent = `${report.overall.totalCorrect} / 60`;
    document.getElementById('repTotalWrong').textContent = report.overall.totalWrong;
    document.getElementById('repTotalUnanswered').textContent = report.overall.totalUnanswered;
    document.getElementById('repOverallAcc').textContent = `${report.overall.overallAccuracy.toFixed(1)}%`;
    document.getElementById('repOverallTime').textContent = `${report.overall.overallAvgTime.toFixed(1)}s`;

    document.getElementById('filterMismatchesOnly').checked = false;
    renderSampleComparisonTable();
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function renderSampleComparisonTable() {
    if (!currentViewedReport) return;
    const tbody = document.getElementById('repSampleComparisonBody');
    const mismatchesOnly = document.getElementById('filterMismatchesOnly').checked;

    const t1Map = new Map(currentViewedReport.trial1.details.map(d => [d.sampleId, d]));
    const t2Map = new Map(currentViewedReport.trial2.details.map(d => [d.sampleId, d]));

    let rowsHtml = '';
    for (let id = 1; id <= CONFIG.TOTAL_SAMPLES; id++) {
      const d1 = t1Map.get(id);
      const d2 = t2Map.get(id);
      if (!d1 || !d2) continue;

      const hasError = d1.status !== 'CORRECT' || d2.status !== 'CORRECT';
      if (mismatchesOnly && !hasError) continue;

      const badge = (val) => {
        if (val === 'OK' || val === 'CORRECT') return `<span class="badge badge-ok">${val}</span>`;
        if (val === 'NG' || val === 'WRONG') return `<span class="badge badge-ng">${val}</span>`;
        return `<span class="badge badge-warn">${val}</span>`;
      };

      const renderCellWithDesc = (choice, desc) => {
        const descHtml = (choice === 'NG' && desc)
          ? `<span class="desc-subtext">${escapeHtml(desc)}</span>`
          : '';
        return `${badge(choice)}${descHtml}`;
      };

      rowsHtml += `
        <tr class="${hasError ? 'row-mismatch' : ''}">
          <td><strong>${d1.sampleLabel}</strong></td>
          <td>${renderCellWithDesc(d1.expected, d1.refNgDesc)}</td>
          <td>${renderCellWithDesc(d1.answer, d1.opNgDesc)}</td>
          <td>${badge(d1.status)}</td>
          <td>${d1.timeTakenSec.toFixed(1)}s</td>
          <td>${renderCellWithDesc(d2.answer, d2.opNgDesc)}</td>
          <td>${badge(d2.status)}</td>
          <td>${d2.timeTakenSec.toFixed(1)}s</td>
        </tr>
      `;
    }

    if (!rowsHtml) {
      rowsHtml = `<tr><td colspan="8" style="text-align:center; color:var(--success); font-weight:600;">Zero mismatches! All 30 samples classified accurately in both trials.</td></tr>`;
    }

    tbody.innerHTML = rowsHtml;
  }

  function finishAndReturnHome() {
    document.getElementById('operatorLoginForm').reset();
    switchTab('operator');
  }

  function formatChoiceWithDescForCSV(choice, desc) {
    if (choice === 'NG' && desc && desc.trim()) {
      return `NG — ${desc.trim()}`;
    }
    return choice;
  }

  function exportIndividualReportCSV() {
    if (!currentViewedReport) return;
    const r = currentViewedReport;
    const t1Map = new Map(r.trial1.details.map(d => [d.sampleId, d]));
    const t2Map = new Map(r.trial2.details.map(d => [d.sampleId, d]));
    const mismatchesOnly = document.getElementById('filterMismatchesOnly')?.checked || false;

    const lines = [
      ['PADGET ELECTRONICS - DIGITAL GRR – VISUAL INSPECTION SYSTEM', '', '', '', '', '', '', `Result: ${r.overall.verdict}`],
      ['Digital GRR Visual Inspection Evaluation Report'],
      [],
      ['1. Operator & Assessment Details'],
      ['Employee Name', r.operatorName, 'Employee ID', r.operatorId],
      ['Assessment Date & Time', new Date(r.completedAt).toLocaleString(), 'Passing Criterion', '>= 80.0% Overall (>= 48 / 60 Correct)'],
      [],
      ['2. Trial 1 vs. Trial 2 Performance Summary'],
      ['Evaluation Metric', 'Trial 1 (30 Samples)', 'Trial 2 (30 Samples – Randomized)'],
      ['Correct Classifications', `${r.trial1.correct} / ${CONFIG.TOTAL_SAMPLES}`, `${r.trial2.correct} / ${CONFIG.TOTAL_SAMPLES}`],
      ['Incorrect / Mismatched', r.trial1.wrong, r.trial2.wrong],
      ['Unanswered (Timeout >30s)', r.trial1.unanswered, r.trial2.unanswered],
      ['Trial Accuracy (%)', `${r.trial1.accuracy.toFixed(1)}%`, `${r.trial2.accuracy.toFixed(1)}%`],
      ['Average Decision Time / Sample', `${r.trial1.avgTime.toFixed(1)}s`, `${r.trial2.avgTime.toFixed(1)}s`],
      [],
      ['3. Consolidated Final GRR Results'],
      ['Total Inspections', 'Total Correct', 'Total Mismatches', 'Total Unanswered', 'Overall GRR Accuracy', 'Overall Avg. Time'],
      [
        r.overall.totalInspected,
        `${r.overall.totalCorrect} / 60`,
        r.overall.totalWrong,
        r.overall.totalUnanswered,
        `${r.overall.overallAccuracy.toFixed(1)}%`,
        `${r.overall.overallAvgTime.toFixed(1)}s`
      ],
      [],
      ['4. Sample-Wise Comparison (Trial 1 vs. Trial 2)'],
      ['Scoring Rule', 'Evaluation status (CORRECT / WRONG) is determined strictly by the OK / NG classification match. NG defect descriptions are displayed for reference only.'],
      [
        'Sample #',
        'Ref. Standard & NG Desc.',
        'Trial 1 Answer & NG Desc.',
        'Trial 1 Result',
        'Trial 1 Time',
        'Trial 2 Answer & NG Desc.',
        'Trial 2 Result',
        'Trial 2 Time'
      ]
    ];

    let sampleRowCount = 0;
    for (let id = 1; id <= CONFIG.TOTAL_SAMPLES; id++) {
      const d1 = t1Map.get(id);
      const d2 = t2Map.get(id);
      if (!d1 || !d2) continue;

      const hasError = d1.status !== 'CORRECT' || d2.status !== 'CORRECT';
      if (mismatchesOnly && !hasError) continue;

      sampleRowCount++;
      lines.push([
        d1.sampleLabel,
        formatChoiceWithDescForCSV(d1.expected, d1.refNgDesc),
        formatChoiceWithDescForCSV(d1.answer, d1.opNgDesc),
        d1.status,
        `${d1.timeTakenSec.toFixed(1)}s`,
        formatChoiceWithDescForCSV(d2.answer, d2.opNgDesc),
        d2.status,
        `${d2.timeTakenSec.toFixed(1)}s`
      ]);
    }

    if (sampleRowCount === 0) {
      lines.push(['Zero mismatches! All 30 samples classified accurately in both trials.']);
    }

    const safeId = r.operatorId.replace(/[^a-zA-Z0-9_-]/g, '_');
    downloadCSV(lines, `GRR_Report_${safeId}.csv`);
  }

  function exportConsolidatedReportsCSV() {
    const reports = getStoredReports();
    if (!reports.length) {
      alert('No assessment reports available to export.');
      return;
    }

    const lines = [
      ['PADGET ELECTRONICS - DIGITAL GRR – VISUAL INSPECTION SYSTEM'],
      ['Operator GRR Assessment Reports Dashboard – Consolidated Summary'],
      ['Export Date & Time', new Date().toLocaleString(), 'Passing Criterion', '>= 80.0% Overall (>= 48 / 60 Correct)'],
      [],
      [
        'Date & Time',
        'Employee Name',
        'Employee ID',
        'Trial 1',
        'Trial 2',
        'Overall Accuracy',
        'Avg. Time',
        'Result'
      ]
    ];

    reports.forEach(r => {
      lines.push([
        new Date(r.completedAt).toLocaleString(),
        r.operatorName,
        r.operatorId,
        `${r.trial1.accuracy.toFixed(1)}% (${r.trial1.correct}/30)`,
        `${r.trial2.accuracy.toFixed(1)}% (${r.trial2.correct}/30)`,
        `${r.overall.overallAccuracy.toFixed(1)}% (${r.overall.totalCorrect}/60)`,
        `${r.overall.overallAvgTime.toFixed(1)}s`,
        r.overall.verdict
      ]);
    });

    downloadCSV(lines, `GRR_All_Operator_Reports_${new Date().toISOString().slice(0, 10)}.csv`);
  }

  function downloadCSV(rowsArray, filename) {
    const csvContent = rowsArray
      .map(row => row.map(cell => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(','))
      .join('\r\n');
    const blob = new Blob(['\uFEFF' + csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  /* ==================== ADMIN: REFERENCE SAMPLE SETUP ==================== */
  async function loadMasterReferenceBank() {
    const bank = await api('admin/bank');
    if (bank.length !== 0 && bank.length !== CONFIG.TOTAL_SAMPLES) {
      throw new Error('Saved reference bank must contain exactly 30 images.');
    }
    adminDraftSlots = bank.length
      ? bank.map((sample, index) => ({
        sampleId: index + 1,
        imageData: sample.imageData,
        standard: sample.standard,
        ngDescription: sample.standard === 'NG' ? (sample.ngDescription || '') : ''
      }))
      : createEmptyAdminDraftSlots();
    renderAdminSetupGrid();
  }

  function showSetupFeedback(message, isError = false) {
    const alertBox = document.getElementById('setupFeedbackAlert');
    alertBox.className = isError ? 'alert alert-danger' : 'alert alert-success';
    alertBox.textContent = message;
    alertBox.style.display = 'block';
  }

  function renderAdminSetupGrid() {
    const grid = document.getElementById('sampleSetupGrid');
    grid.innerHTML = adminDraftSlots
      .map((slot, idx) => {
        const isNg = slot.standard === 'NG';
        return `
        <div class="sample-slot">
          <div class="sample-slot-header">
            <span>Sample #${String(idx + 1).padStart(2, '0')}</span>
            <span class="badge ${slot.standard === 'OK' ? 'badge-ok' : 'badge-ng'}">${slot.standard}</span>
          </div>
          <label class="slot-preview" title="Click to upload or replace image">
            ${
              slot.imageData
                ? `<img src="${slot.imageData}" alt="Sample ${idx + 1}" />`
                : `<span>+ Upload Image<br/>(JPG / PNG / WEBP)</span>`
            }
            <input type="file" accept="image/*" class="single-slot-file" data-index="${idx}" style="display:none;" />
          </label>
          <div class="slot-controls">
            <select class="slot-std-select ${slot.standard === 'OK' ? 'val-ok' : 'val-ng'}" data-index="${idx}">
              <option value="OK" ${slot.standard === 'OK' ? 'selected' : ''}>OK (Good)</option>
              <option value="NG" ${slot.standard === 'NG' ? 'selected' : ''}>NG (Defect)</option>
            </select>
          </div>
          ${
            isNg
              ? `<input type="text" class="slot-desc-input" data-index="${idx}" maxlength="120" value="${escapeHtml(slot.ngDescription || '')}" placeholder="Optional NG defect description (e.g., Solder bridge)" />`
              : ''
          }
        </div>
      `;
      })
      .join('');

    updateSetupQuotaBadges();
  }

  function updateSlotStandard(index, newVal) {
    adminDraftSlots[index].standard = newVal;
    if (newVal !== 'NG') {
      adminDraftSlots[index].ngDescription = '';
    }
    renderAdminSetupGrid();
  }

  function updateSlotNgDescription(index, descText) {
    adminDraftSlots[index].ngDescription = descText;
  }

  function updateSetupQuotaBadges() {
    const uploadedCount = adminDraftSlots.filter(s => Boolean(s.imageData)).length;
    const okCount = adminDraftSlots.filter(s => s.standard === 'OK').length;
    const ngCount = adminDraftSlots.filter(s => s.standard === 'NG').length;

    const pUp = document.getElementById('pillUploaded');
    const pOk = document.getElementById('pillOkCount');
    const pNg = document.getElementById('pillNgCount');

    pUp.textContent = `Images: ${uploadedCount} / 30`;
    pOk.textContent = `OK: ${okCount} / 15`;
    pNg.textContent = `NG: ${ngCount} / 15`;

    pUp.className = 'quota-pill ' + (uploadedCount === 30 ? 'valid' : 'invalid');
    pOk.className = 'quota-pill ' + (okCount === 15 ? 'valid' : 'invalid');
    pNg.className = 'quota-pill ' + (ngCount === 15 ? 'valid' : 'invalid');

    const isValid = uploadedCount === 30 && okCount === 15 && ngCount === 15;
    document.getElementById('btnSaveMasterConfig').disabled = !isValid;
    document.getElementById('btnLoadDemoData').disabled = false;
  }

  function compressImageFile(file, maxWidth = 1920, quality = 0.90) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = e => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement('canvas');
          let w = img.width;
          let h = img.height;
          if (w > maxWidth) {
            h = Math.round((h * maxWidth) / w);
            w = maxWidth;
          }
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL('image/jpeg', quality));
        };
        img.onerror = reject;
        img.src = e.target.result;
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  async function handleSingleSlotImageUpload(file, slotIndex) {
    if (!file) return;
    try {
      const dataUrl = await compressImageFile(file);
      adminDraftSlots[slotIndex].imageData = dataUrl;
      renderAdminSetupGrid();
    } catch {
      alert('Failed to process selected image file.');
    }
  }

  async function handleBulkImageUpload(event) {
    const files = Array.from(event.target.files).slice(0, CONFIG.TOTAL_SAMPLES);
    if (!files.length) return;

    for (let i = 0; i < files.length; i++) {
      try {
        const dataUrl = await compressImageFile(files[i]);
        adminDraftSlots[i].imageData = dataUrl;
      } catch (err) {
        console.error('Error processing file:', files[i].name, err);
      }
    }
    event.target.value = '';
    renderAdminSetupGrid();
  }

  function clearAdminDraft() {
    if (!confirm('Clear all 30 draft slots?')) return;
    adminDraftSlots = createEmptyAdminDraftSlots();
    document.getElementById('setupFeedbackAlert').style.display = 'none';
    renderAdminSetupGrid();
  }

  async function saveMasterReferenceConfig() {
    const uploadedCount = adminDraftSlots.filter(s => Boolean(s.imageData)).length;
    const okCount = adminDraftSlots.filter(s => s.standard === 'OK').length;
    const ngCount = adminDraftSlots.filter(s => s.standard === 'NG').length;

    if (uploadedCount !== 30 || okCount !== 15 || ngCount !== 15) {
      alert('Validation Error: Exactly 30 images (15 OK and 15 NG) are required.');
      return;
    }

    try {
      await ReferenceVault.saveToStorage(adminDraftSlots);
      updateLoginReadinessUI();
      showSetupFeedback('30 reference images saved and activated for operator assessments.');
    } catch (e) {
      showSetupFeedback('Unable to save images: ' + e.message, true);
    }
  }

  function loadDemoPCBDataset() {
    const defectTypes = [
      'MISSING COMPONENT (C14)',
      'SOLDER BRIDGE ON IC PINS',
      'CRACKED RESISTOR BODY',
      'LIFTED COPPER TRACE',
      'FOREIGN CONTAMINATION',
      'REVERSED DIODE POLARITY',
      'INSUFFICIENT SOLDER FILLET',
      'BURNT PAD / SCORCH MARK',
      'BENT CONNECTOR PIN',
      'DELAMINATED SOLDER MASK',
      'TOMBSTONED CAPACITOR',
      'COLD SOLDER JOINT',
      'SCRATCHED CIRCUIT TRACK',
      'MISSING FIDUCIAL MARK',
      'CHIPPED IC PACKAGE'
    ];

    const generated = [];
    for (let i = 0; i < CONFIG.TOTAL_SAMPLES; i++) {
      const isOk = i < 15;
      const ngReason = isOk ? '' : defectTypes[i - 15];
      generated.push({
        sampleId: i + 1,
        standard: isOk ? 'OK' : 'NG',
        ngDescription: ngReason,
        imageData: renderSyntheticPCBSample(i + 1, isOk, ngReason)
      });
    }

    adminDraftSlots = generated;
    renderAdminSetupGrid();
    const alertBox = document.getElementById('setupFeedbackAlert');
    alertBox.textContent = '30 sample images (15 OK + 15 NG with editable defect remarks) generated. Click "Save Master Configuration" to activate.';
    alertBox.style.display = 'block';
  }

  function renderSyntheticPCBSample(sampleNum, isOk) {
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 840;
    const ctx = canvas.getContext('2d');
    ctx.scale(2, 2);

    ctx.fillStyle = '#0d4f2b';
    ctx.fillRect(0, 0, 640, 420);

    ctx.strokeStyle = 'rgba(255,255,255,0.05)';
    ctx.lineWidth = 1;
    for (let x = 0; x < 640; x += 20) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, canvas.height); ctx.stroke();
    }
    for (let y = 0; y < 420; y += 20) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(canvas.width, y); ctx.stroke();
    }

    ctx.strokeStyle = '#22c55e';
    ctx.lineWidth = 4;
    const offset = (sampleNum % 5) * 8;
    ctx.beginPath();
    ctx.moveTo(60, 100 + offset);
    ctx.lineTo(220, 100 + offset);
    ctx.lineTo(260, 150 + offset);
    ctx.lineTo(540, 150 + offset);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(80, 290 - offset);
    ctx.lineTo(310, 290 - offset);
    ctx.lineTo(350, 240 - offset);
    ctx.lineTo(560, 240 - offset);
    ctx.stroke();

    ctx.fillStyle = '#1e293b';
    ctx.fillRect(250, 145, 140, 110);
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 2;
    ctx.strokeRect(250, 145, 140, 110);

    for (let p = 0; p < 6; p++) {
      const px = 265 + p * 20;
      ctx.fillStyle = '#cbd5e1';
      ctx.fillRect(px, 128, 10, 17);
      ctx.fillRect(px, 255, 10, 17);

      ctx.fillStyle = '#e2e8f0';
      ctx.beginPath();
      ctx.arc(px + 5, 125, 6, 0, Math.PI * 2);
      ctx.arc(px + 5, 275, 6, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = '#d97706';
    ctx.fillRect(140, 175, 44, 24);
    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(134, 175, 8, 24);
    ctx.fillRect(182, 175, 8, 24);

    ctx.fillStyle = '#0f172a';
    ctx.fillRect(450, 180, 48, 22);
    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(444, 180, 8, 22);
    ctx.fillRect(496, 180, 8, 22);

    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 14px monospace';
    ctx.fillText(`UNIT ID: PCB-${String(sampleNum).padStart(3, '0')}`, 24, 34);
    ctx.fillText('U1', 312, 205);
    ctx.fillText('C14', 148, 166);
    ctx.fillText('R08', 460, 170);

    if (!isOk) {
      const defectIdx = (sampleNum - 16) % 5;
      if (defectIdx === 0) {
        ctx.fillStyle = '#0d4f2b';
        ctx.fillRect(132, 172, 62, 30);
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = 2;
        ctx.strokeRect(134, 175, 56, 24);
      } else if (defectIdx === 1) {
        ctx.fillStyle = '#cbd5e1';
        ctx.beginPath();
        ctx.ellipse(295, 132, 22, 9, 0, 0, Math.PI * 2);
        ctx.fill();
      } else if (defectIdx === 2) {
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(462, 178);
        ctx.lineTo(476, 192);
        ctx.lineTo(470, 204);
        ctx.stroke();
      } else if (defectIdx === 3) {
        ctx.fillStyle = '#111827';
        ctx.beginPath();
        ctx.arc(485, 250, 18, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.strokeStyle = '#dc2626';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(210, 85);
        ctx.lineTo(245, 125);
        ctx.stroke();
      }
    }

    return canvas.toDataURL('image/jpeg', 0.86);
  }

  /* ==================== ADMIN: REPORTS DASHBOARD ==================== */
  function renderAdminReportsTable() {
    const reports = getStoredReports();
    const search = (document.getElementById('reportSearchInput').value || '').trim().toLowerCase();
    const statusFilter = document.getElementById('reportStatusFilter').value;
    const tbody = document.getElementById('adminReportsTableBody');

    const filtered = reports.filter(r => {
      const matchesText =
        r.operatorName.toLowerCase().includes(search) ||
        r.operatorId.toLowerCase().includes(search);
      const matchesStatus = statusFilter === 'ALL' || r.overall.verdict === statusFilter;
      return matchesText && matchesStatus;
    });

    if (!filtered.length) {
      tbody.innerHTML = `<tr><td colspan="9" style="text-align:center; color:var(--text-muted); padding:20px;">No operator GRR assessment records found.</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered
      .map(r => {
        const isPass = r.overall.verdict === 'PASS';
        return `
          <tr>
            <td>${new Date(r.completedAt).toLocaleString()}</td>
            <td><strong>${escapeHtml(r.operatorName)}</strong></td>
            <td>${escapeHtml(r.operatorId)}</td>
            <td>${r.trial1.accuracy.toFixed(1)}% (${r.trial1.correct}/30)</td>
            <td>${r.trial2.accuracy.toFixed(1)}% (${r.trial2.correct}/30)</td>
            <td><strong>${r.overall.overallAccuracy.toFixed(1)}%</strong> (${r.overall.totalCorrect}/60)</td>
            <td>${r.overall.overallAvgTime.toFixed(1)}s</td>
            <td><span class="badge ${isPass ? 'badge-ok' : 'badge-ng'}">${r.overall.verdict}</span></td>
            <td>
              <button type="button" class="btn btn-outline btn-view-report" data-report-id="${r.reportId}" style="padding:5px 10px; font-size:0.8rem;">
                View Report
              </button>
            </td>
          </tr>
        `;
      })
      .join('');
  }

  function openStoredReport(reportId) {
    const reports = getStoredReports();
    const found = reports.find(r => r.reportId === reportId);
    if (!found) return;
    renderIndividualReport(found);
    showOnlySection('view-report');
  }

  async function clearAllStoredReports(){if(!confirm('Delete all reports?'))return;try{await api('admin/reports','DELETE');reports=[];renderAdminReportsTable();}catch(e){alert(e.message);}}

  function bindAllEvents() {
    // Top Navigation buttons
    document.querySelectorAll('.nav-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        switchTab(btn.dataset.view);
      });
    });

    // Session Recovery
    document.getElementById('btnResumeSession').addEventListener('click', resumeInterruptedSession);
    document.getElementById('btnDiscardSession').addEventListener('click', discardInterruptedSession);

    // Operator Login & Instructions
    document.getElementById('operatorLoginForm').addEventListener('submit', handleOperatorLogin);
    document.getElementById('btnCancelToLogin').addEventListener('click', cancelToLogin);
    document.getElementById('btnStartTrial1').addEventListener('click', () => beginTrial(1));
    document.getElementById('btnStartTrial2').addEventListener('click', () => beginTrial(2));

    // Assessment Decisions & NG Drawer
    const btnToggleZoom = document.getElementById('btnToggleActualSize');
    if (btnToggleZoom) {
      btnToggleZoom.addEventListener('click', () => {
        const stageBox = document.getElementById('inspectionStageBox');
        const isActual = stageBox.classList.toggle('actual-size-mode');
        btnToggleZoom.textContent = isActual ? 'Fit to Screen Width' : '100% Native Pixel Size';
      });
    }

    document.getElementById('btnDecisionOK').addEventListener('click', () => submitSampleDecision('OK'));
    document.getElementById('btnDecisionNG').addEventListener('click', openNgRemarkDrawer);
    document.getElementById('btnConfirmNg').addEventListener('click', () => confirmNgDecision(false));
    document.getElementById('btnSkipNgDesc').addEventListener('click', () => confirmNgDecision(true));
    document.getElementById('btnCancelNg').addEventListener('click', cancelNgRemarkDrawer);
    document.getElementById('operatorNgDescInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        confirmNgDecision(false);
      }
    });

    // Report Actions
    document.getElementById('btnExportIndividualCSV').addEventListener('click', exportIndividualReportCSV);
    document.getElementById('btnPrintReport').addEventListener('click', () => window.print());
    document.getElementById('btnFinishReport').addEventListener('click', finishAndReturnHome);
    document.getElementById('filterMismatchesOnly').addEventListener('change', renderSampleComparisonTable);

    // Admin Auth & Credentials
    document.getElementById('adminInitialSetupForm').addEventListener('submit', handleAdminInitialSetup);
    document.getElementById('adminLoginForm').addEventListener('submit', handleAdminLogin);
    document.querySelectorAll('.btn-back-operator').forEach(btn => {
      btn.addEventListener('click', () => switchTab('operator'));
    });
    document.querySelectorAll('.btn-lock-admin').forEach(btn => {
      btn.addEventListener('click', lockAdminSession);
    });
    document.getElementById('btnToggleCredPanel').addEventListener('click', toggleCredentialUpdatePanel);
    document.getElementById('btnCloseCredPanel').addEventListener('click', showReferenceWorkspace);
    document.getElementById('adminUpdateCredsForm').addEventListener('submit', handleAdminUpdateCredentials);

    // Admin Reference Setup Actions
    document.getElementById('btnLoadDemoData').addEventListener('click', () => {
      showReferenceWorkspace();
      loadDemoPCBDataset();
    });
    document.getElementById('btnClearAdminDraft').addEventListener('click', () => {
      showReferenceWorkspace();
      clearAdminDraft();
    });
    document.getElementById('bulkImageInput').addEventListener('change', handleBulkImageUpload);
    document.getElementById('btnSaveMasterConfig').addEventListener('click', saveMasterReferenceConfig);

    // Delegated events for the 30 Sample Slots Grid
    const setupGrid = document.getElementById('sampleSetupGrid');
    setupGrid.addEventListener('change', (e) => {
      if (e.target.classList.contains('single-slot-file')) {
        const idx = Number(e.target.dataset.index);
        handleSingleSlotImageUpload(e.target.files[0], idx);
      } else if (e.target.classList.contains('slot-std-select')) {
        const idx = Number(e.target.dataset.index);
        updateSlotStandard(idx, e.target.value);
      }
    });
    setupGrid.addEventListener('input', (e) => {
      if (e.target.classList.contains('slot-desc-input')) {
        const idx = Number(e.target.dataset.index);
        updateSlotNgDescription(idx, e.target.value);
      }
    });

    // Admin Reports Dashboard
    document.getElementById('btnExportAllCSV').addEventListener('click', exportConsolidatedReportsCSV);
    document.getElementById('btnClearHistory').addEventListener('click', clearAllStoredReports);
    document.getElementById('reportSearchInput').addEventListener('input', renderAdminReportsTable);
    document.getElementById('reportStatusFilter').addEventListener('change', renderAdminReportsTable);
    document.getElementById('adminReportsTableBody').addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-view-report');
      if (btn) openStoredReport(btn.dataset.reportId);
    });
  }

  window.addEventListener('DOMContentLoaded', async () => {
    await isolateClonedTabState();
    bindAllEvents();
    try { await refresh(); } catch(e) { alert(e.message); }
    renderAdminSetupGrid();
    updateLoginReadinessUI();
    checkForInterruptedSession();
  });
})();
