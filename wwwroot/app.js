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
      SUPERADMIN_SESSION: 'grr_v1_superadmin_tab_session',
      SUPERADMIN_USERNAME: 'grr_v1_superadmin_username',
      ASSESSMENT_OWNER: 'grr_v1_assessment_owner_context',
      TAB_ID: 'grr_v2_tab_id',
      REFERENCE_CATEGORY: 'grr_v1_reference_category'
    }
  };

  /**
   * Encapsulated Master Reference Vault (Answer Key Isolation)
   */
  let samples = [], reports = [], adminUser = '';
  let assessmentIssueTypes = [];
  let superAdminUsername = '';
  let superAdminAdmins = [];
  let superAdminReports = [];
  let editingSuperAdminAdminId = null;
  let tabIsolationChannel = null;
  async function isolateClonedTabState() {
    if (typeof BroadcastChannel === 'undefined') return;

    let tabId = sessionStorage.getItem(CONFIG.STORAGE_KEYS.TAB_ID);
    if (!tabId) {
      tabId = createTabId();
      sessionStorage.setItem(CONFIG.STORAGE_KEYS.TAB_ID, tabId);
    }

    const navigationEntry = performance.getEntriesByType('navigation')[0];
    if (navigationEntry && navigationEntry.type === 'reload') return;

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
      sessionStorage.removeItem(CONFIG.STORAGE_KEYS.SUPERADMIN_SESSION);
      sessionStorage.removeItem(CONFIG.STORAGE_KEYS.SUPERADMIN_USERNAME);
      sessionStorage.removeItem(CONFIG.STORAGE_KEYS.ASSESSMENT_OWNER);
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
    const superAdminSession = sessionStorage.getItem(CONFIG.STORAGE_KEYS.SUPERADMIN_SESSION);
    if (superAdminSession) headers['X-SuperAdmin-Session'] = superAdminSession;
    const assessmentOwner = sessionStorage.getItem(CONFIG.STORAGE_KEYS.ASSESSMENT_OWNER);
    if (assessmentOwner) headers['X-Assessment-Owner'] = assessmentOwner;
    const response = await fetch('/api/'+path, {method, headers, ...(body === undefined ? {} : {body:JSON.stringify(body)})});
    if (!response.ok) {
      const message = await response.text();
      throw new Error(message || 'Server request failed: '+response.status);
    }
    const text = await response.text(); return text ? JSON.parse(text) : null;
  }
  async function refresh() {
    const status = await api('status');
    assessmentCategory = status.categoryName || 'Default';
    samples = status.categoryName ? await api('samples') : [];
    assessmentIssueTypes = status.categoryName ? await api('assessment-issues') : [];
    renderOperatorNgIssueOptions();
    return status;
  }

  function renderOperatorNgIssueOptions() {
    const select = document.getElementById('operatorNgIssueType');
    select.innerHTML = '';
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = assessmentIssueTypes.length
      ? 'Choose an issue from the list...'
      : 'No issue types configured for this category';
    select.appendChild(placeholder);
    assessmentIssueTypes.forEach(issueType => {
      const option = document.createElement('option');
      option.value = issueType;
      option.textContent = issueType;
      select.appendChild(option);
    });
  }
  async function adminRefresh() { reports=await api('admin/reports'); }
  const ReferenceVault = {
    isConfigured:()=>samples.length===30,
    getOperatorSamples:()=>samples.map(s=>({...s})),
    async saveToStorage(categoryName, items){await api('admin/category-bank','PUT',{categoryName,samples:items});}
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
  let selectedCategory = 'Default';
  let assessmentCategory = 'Default';
  let adminDraftDirty = false;
  let adminNgIssueTypes = [];
  let adminNgIssueCategory = '';
  let adminNgIssueTypesDirty = false;
  let adminNgIssueTypesLoaded = false;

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

  function showSuperAdminPanel(panelName) {
    const panels = {
      manage: 'superAdminManagePanel',
      reports: 'superAdminReportsPanel',
      credentials: 'superAdminCredentialsPanel'
    };
    Object.entries(panels).forEach(([name, panelId]) => {
      const isActive = name === panelName;
      document.getElementById(panelId).style.display = isActive ? 'block' : 'none';
      const button = document.querySelector(`[data-superadmin-panel="${name}"]`);
      button.classList.toggle('active', isActive);
      button.setAttribute('aria-selected', String(isActive));
    });
  }

  function setSuperAdminCreateFormVisible(visible) {
    document.getElementById('superAdminCreateForm').style.display = visible ? 'grid' : 'none';
    const button = document.getElementById('btnToggleSuperAdminCreate');
    button.textContent = visible ? 'Cancel' : 'Create Admin';
    button.setAttribute('aria-expanded', String(visible));
    if (visible) document.getElementById('superAdminNewAdminUsername').focus();
  }

  async function switchTab(tabName) {
    if (activeSession && activeSession.status === 'IN_PROGRESS') {
      alert('Navigation is locked while an active Operator Assessment trial is in progress.');
      return;
    }
    if (tabName !== 'superadmin' && sessionStorage.getItem(CONFIG.STORAGE_KEYS.SUPERADMIN_SESSION)) {
      const signOutError = await clearSuperAdminSession(false);
      if (signOutError) alert('Signed out in this tab, but the server could not confirm token revocation: ' + signOutError);
    }
    if (tabName === 'superadmin' &&
        (sessionStorage.getItem(CONFIG.STORAGE_KEYS.ADMIN_SESSION) ||
         sessionStorage.getItem(CONFIG.STORAGE_KEYS.ASSESSMENT_OWNER))) {
      try {
        await endAdminSession();
      } catch (e) {
        alert('Unable to clear the previous Admin session: ' + e.message);
        return;
      }
    }
    if ((tabName === 'operator' || tabName === 'operator-login') &&
        sessionStorage.getItem(CONFIG.STORAGE_KEYS.ADMIN_SESSION) && adminNgIssueTypesDirty) {
      const saved = await saveAdminNgIssueTypes();
      if (!saved) return;
    }
    if ((tabName === 'operator' || tabName === 'operator-login') &&
        sessionStorage.getItem(CONFIG.STORAGE_KEYS.ADMIN_SESSION) && adminDraftDirty) {
      const saved = await saveMasterReferenceConfig();
      if (!saved) return;
    }

    document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));

    if (tabName === 'superadmin') {
      const superAdminNav = document.getElementById('nav-superadmin');
      if (superAdminNav) superAdminNav.classList.add('active');
      showOnlySection('view-superadmin');
      await openSuperAdminWorkspace();
    } else if (tabName === 'operator' || tabName === 'operator-login') {
      if (sessionStorage.getItem(CONFIG.STORAGE_KEYS.ADMIN_SESSION)) {
        try {
          await loadReferenceCategories();
          const categoryName = selectedCategory;
          if (!categoryName) throw new Error('Create and select a category before starting an assessment.');
          const ownerContext = await api('admin/assessment-context', 'POST', { categoryName });
          sessionStorage.setItem(CONFIG.STORAGE_KEYS.ASSESSMENT_OWNER, ownerContext.token);
          assessmentCategory = ownerContext.categoryName;
          const status = await refresh();
          if (status.categoryName !== ownerContext.categoryName || samples.length !== CONFIG.TOTAL_SAMPLES) {
            throw new Error(`Unable to load the saved images for category "${ownerContext.categoryName}".`);
          }
          await endAdminSession(true);
          adminDraftDirty = false;
        } catch (e) {
          alert('Unable to prepare the operator assessment: ' + e.message);
          return;
        }
      } else if (sessionStorage.getItem(CONFIG.STORAGE_KEYS.ASSESSMENT_OWNER)) {
        try {
          const ownerContext = await api('assessment-owner');
          const status = await refresh();
          if (status.categoryName !== ownerContext.categoryName || samples.length !== CONFIG.TOTAL_SAMPLES) {
            throw new Error(`Unable to load the saved images for category "${ownerContext.categoryName}".`);
          }
        } catch (e) {
          alert('Unable to reload the saved assessment configuration: ' + e.message + ' Sign in as Admin and lock Admin again; the saved configuration is unchanged.');
          return;
        }
      }
      const opNav = document.getElementById('nav-operator');
      if (opNav) opNav.classList.add('active');
      updateAssessmentCategoryNotice();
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

  function showSuperAdminLogin(message = '') {
    document.getElementById('superAdminLoginPanel').style.display = 'block';
    document.getElementById('superAdminWorkspace').style.display = 'none';
    const feedback = document.getElementById('superAdminLoginFeedback');
    feedback.textContent = message;
    feedback.style.display = message ? 'block' : 'none';
  }

  async function openSuperAdminWorkspace() {
    if (!sessionStorage.getItem(CONFIG.STORAGE_KEYS.SUPERADMIN_SESSION)) {
      showSuperAdminLogin();
      return;
    }

    try {
      const [admins, allReports] = await Promise.all([
        api('superadmin/admins'),
        api('superadmin/reports')
      ]);
      superAdminAdmins = admins;
      superAdminReports = allReports;
      renderSuperAdminReportAdminFilter();
      superAdminUsername = sessionStorage.getItem(CONFIG.STORAGE_KEYS.SUPERADMIN_USERNAME) || '';
      document.getElementById('superAdminUpdatedUsername').value = superAdminUsername;
      document.getElementById('superAdminLoginPanel').style.display = 'none';
      document.getElementById('superAdminWorkspace').style.display = 'block';
      showSuperAdminPanel('manage');
      renderSuperAdminAdmins();
      renderSuperAdminReports();
    } catch (e) {
      if (e.message.endsWith(': 401')) {
        sessionStorage.removeItem(CONFIG.STORAGE_KEYS.SUPERADMIN_SESSION);
        sessionStorage.removeItem(CONFIG.STORAGE_KEYS.SUPERADMIN_USERNAME);
      }
      showSuperAdminLogin(e.message);
    }
  }

  async function handleSuperAdminLogin(event) {
    event.preventDefault();
    const feedback = document.getElementById('superAdminLoginFeedback');
    try {
      const session = await api('superadmin/login', 'POST', {
        username: document.getElementById('superAdminLoginUsername').value.trim(),
        password: document.getElementById('superAdminLoginPassword').value
      });
      sessionStorage.setItem(CONFIG.STORAGE_KEYS.SUPERADMIN_SESSION, session.token);
      sessionStorage.setItem(CONFIG.STORAGE_KEYS.SUPERADMIN_USERNAME, session.username);
      superAdminUsername = session.username;
      document.getElementById('superAdminLoginPassword').value = '';
      await openSuperAdminWorkspace();
    } catch (e) {
      feedback.textContent = e.message.endsWith(': 401') ? 'SuperAdmin username or password is incorrect.' : e.message;
      feedback.style.display = 'block';
    }
  }

  async function handleSuperAdminSignOut() {
    const signOutError = await clearSuperAdminSession(true);
    if (signOutError) alert('Signed out in this tab, but the server could not confirm token revocation: ' + signOutError);
  }

  async function clearSuperAdminSession(showLoginPanel) {
    let signOutError = '';
    if (sessionStorage.getItem(CONFIG.STORAGE_KEYS.SUPERADMIN_SESSION)) {
      try {
        await api('superadmin/logout', 'POST');
      } catch (e) {
        if (!e.message.endsWith(': 401')) signOutError = e.message;
      }
    }
    sessionStorage.removeItem(CONFIG.STORAGE_KEYS.SUPERADMIN_SESSION);
    sessionStorage.removeItem(CONFIG.STORAGE_KEYS.SUPERADMIN_USERNAME);
    superAdminUsername = '';
    superAdminAdmins = [];
    superAdminReports = [];
    editingSuperAdminAdminId = null;
    document.getElementById('superAdminCreateForm').reset();
    setSuperAdminCreateFormVisible(false);
    document.getElementById('superAdminCredentialsForm').reset();
    if (showLoginPanel) {
      document.getElementById('superAdminLoginForm').reset();
      showSuperAdminLogin();
    }
    return signOutError;
  }

  function showSuperAdminFeedback(elementId, message, isError = false) {
    const feedback = document.getElementById(elementId);
    feedback.className = isError ? 'alert alert-danger' : 'alert alert-success';
    feedback.textContent = message;
    feedback.style.display = 'block';
  }

  function renderSuperAdminAdmins() {
    const tbody = document.getElementById('superAdminAdminTableBody');
    if (!superAdminAdmins.length) {
      tbody.innerHTML = '<tr><td colspan="2" style="text-align:center; color:var(--text-muted);">No admin accounts exist.</td></tr>';
      return;
    }

    tbody.innerHTML = superAdminAdmins.map(admin => {
      const isEditing = editingSuperAdminAdminId === admin.id;
      return `
        <tr data-admin-id="${escapeHtml(admin.id)}">
          <td>
            ${isEditing ? `
              <div class="superadmin-admin-edit-fields">
                <input type="text" class="form-control superadmin-admin-username" value="${escapeHtml(admin.username)}" maxlength="200" aria-label="Admin username" />
                <div class="password-field">
                  <input type="password" class="form-control superadmin-admin-password" minlength="8" placeholder="New password (optional)" aria-label="New admin password" autocomplete="new-password" />
                  <button type="button" class="password-toggle" data-password-toggle aria-label="Show password" title="Show password">
                    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>
                  </button>
                </div>
              </div>
            ` : `<strong>${escapeHtml(admin.username)}</strong>`}
          </td>
          <td>
            <div class="superadmin-row-actions">
              ${isEditing
                ? '<button type="button" class="btn btn-primary" data-admin-action="save">Save</button><button type="button" class="btn btn-outline" data-admin-action="cancel">Cancel</button>'
                : '<button type="button" class="btn btn-outline" data-admin-action="edit">Edit</button><button type="button" class="btn btn-danger" data-admin-action="delete">Delete</button>'}
            </div>
          </td>
        </tr>
      `;
    }).join('');
  }

  function renderSuperAdminReportAdminFilter() {
    const filter = document.getElementById('superAdminReportAdminFilter');
    const selectedAdminId = filter.value;
    filter.innerHTML = '<option value="ALL">All Admins</option>' + superAdminAdmins
      .map(admin => `<option value="${escapeHtml(admin.id)}">${escapeHtml(admin.username)}</option>`)
      .join('');
    if (selectedAdminId !== 'ALL' && superAdminAdmins.some(admin => admin.id === selectedAdminId)) {
      filter.value = selectedAdminId;
    }
  }

  function getSuperAdminNameForReport(report) {
    if (!report.adminId) return 'Unassigned report';
    return superAdminAdmins.find(admin => admin.id === report.adminId)?.username || 'Deleted admin';
  }

  function getReportDueStatus(completedAtValue) {
    const completedAt = Date.parse(completedAtValue);
    if (!Number.isFinite(completedAt)) return { daysLeft: null, color: 'unknown' };

    const daysElapsed = Math.max(0, Math.floor((Date.now() - completedAt) / (24 * 60 * 60 * 1000)));
    const daysLeft = Math.max(0, 90 - daysElapsed);
    const color = daysLeft < 5 ? 'red' : daysLeft < 10 ? 'yellow' : 'green';
    return { daysLeft, color };
  }

  function renderSuperAdminReports() {
    const tbody = document.getElementById('superAdminReportTableBody');
    const search = document.getElementById('superAdminReportSearch').value.trim().toLowerCase();
    const adminFilter = document.getElementById('superAdminReportAdminFilter').value;
    const resultFilter = document.getElementById('superAdminReportResultFilter').value;
    const dueFilter = document.getElementById('superAdminReportDueFilter').value;
    const sortOrder = document.getElementById('superAdminReportSort').value;
    const filtered = superAdminReports.filter(report => {
      if (adminFilter !== 'ALL' && report.adminId !== adminFilter) return false;
      if (resultFilter !== 'ALL' && report.overall?.verdict !== resultFilter) return false;
      if (dueFilter !== 'ALL' && getReportDueStatus(report.completedAt).color !== dueFilter) return false;
      const fields = [
        getSuperAdminNameForReport(report),
        report.operatorName,
        report.operatorId,
        report.categoryName,
        report.conductedBy,
        report.overall?.verdict
      ];
      return fields.some(value => String(value || '').toLowerCase().includes(search));
    });
    filtered.sort((left, right) => {
      if (sortOrder === 'accuracy-desc') return (right.overall?.overallAccuracy || 0) - (left.overall?.overallAccuracy || 0);
      if (sortOrder === 'accuracy-asc') return (left.overall?.overallAccuracy || 0) - (right.overall?.overallAccuracy || 0);
      const dateDifference = Date.parse(left.completedAt) - Date.parse(right.completedAt);
      return sortOrder === 'date-asc' ? dateDifference : -dateDifference;
    });
    document.getElementById('superAdminReportCount').textContent =
      `Showing ${filtered.length} of ${superAdminReports.length} reports`;

    if (!filtered.length) {
      tbody.innerHTML = '<tr><td colspan="12" style="text-align:center; color:var(--text-muted); padding:20px;">No assessment reports found.</td></tr>';
      return;
    }

    tbody.innerHTML = filtered.map(report => {
      const isPass = report.overall.verdict === 'PASS';
      const dueStatus = getReportDueStatus(report.completedAt);
      const countdownClass = dueStatus.color === 'red' ? ' is-danger' : dueStatus.color === 'yellow' ? ' is-warning' : '';
      const countdown = dueStatus.daysLeft === null
        ? 'Unknown'
        : `${dueStatus.daysLeft} day${dueStatus.daysLeft === 1 ? '' : 's'} left`;
      return `
        <tr>
          <td>${new Date(report.completedAt).toLocaleString()}</td>
          <td>${escapeHtml(getSuperAdminNameForReport(report))}</td>
          <td>${escapeHtml(report.operatorName || '')}</td>
          <td>${escapeHtml(report.operatorId || '')}</td>
          <td>${escapeHtml(report.categoryName || '')}</td>
          <td>${escapeHtml(report.conductedBy || '')}</td>
          <td>${report.trial1.accuracy.toFixed(1)}% (${report.trial1.correct}/30)</td>
          <td>${report.trial2.accuracy.toFixed(1)}% (${report.trial2.correct}/30)</td>
          <td>${report.overall.overallAccuracy.toFixed(1)}%</td>
          <td><span class="badge ${isPass ? 'badge-ok' : 'badge-ng'}">${report.overall.verdict}</span></td>
          <td>
            <div class="superadmin-row-actions superadmin-report-actions">
              <button type="button" class="btn btn-outline btn-superadmin-view-report" data-report-id="${escapeHtml(report.reportId)}">View</button>
              <button type="button" class="btn btn-danger btn-superadmin-delete-report" data-report-id="${escapeHtml(report.reportId)}" aria-label="Delete report" title="Delete report">
                <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 6h18M8 6V4h8v2m3 0-.9 14H5.9L5 6m4 4v6m6-6v6"/></svg>
              </button>
            </div>
          </td>
          <td><span class="report-age-countdown${countdownClass}" aria-label="${countdown}" title="${countdown}">${countdown}</span></td>
        </tr>
      `;
    }).join('');
  }

  async function handleSuperAdminCreateAdmin(event) {
    event.preventDefault();
    try {
      await api('superadmin/admins', 'POST', {
        username: document.getElementById('superAdminNewAdminUsername').value.trim(),
        password: document.getElementById('superAdminNewAdminPassword').value
      });
      event.target.reset();
      setSuperAdminCreateFormVisible(false);
      showSuperAdminFeedback('superAdminAdminFeedback', 'Admin account created.');
      await openSuperAdminWorkspace();
    } catch (e) {
      showSuperAdminFeedback('superAdminAdminFeedback', 'Unable to create admin: ' + e.message, true);
    }
  }

  function togglePasswordVisibility(button) {
    const input = button.closest('.password-field').querySelector('input');
    const isVisible = input.type === 'password';
    input.type = isVisible ? 'text' : 'password';
    button.setAttribute('aria-label', isVisible ? 'Hide password' : 'Show password');
    button.title = isVisible ? 'Hide password' : 'Show password';
    button.innerHTML = isVisible
      ? '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m3 3 18 18M10.6 10.6a2 2 0 0 0 2.8 2.8"/><path d="M9.9 5.2A10.7 10.7 0 0 1 12 5c6.4 0 10 7 10 7a15.7 15.7 0 0 1-3.1 3.8M6.2 6.2C3.5 8 2 12 2 12s3.6 7 10 7a10.5 10.5 0 0 0 4-.8"/></svg>'
      : '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>';
  }

  async function handleSuperAdminAdminAction(event) {
    const button = event.target.closest('button[data-admin-action]');
    if (!button) return;
    const row = button.closest('tr');
    const adminId = row.dataset.adminId;
    const action = button.dataset.adminAction;
    if (action === 'edit') {
      editingSuperAdminAdminId = adminId;
      renderSuperAdminAdmins();
      return;
    }
    if (action === 'cancel') {
      editingSuperAdminAdminId = null;
      renderSuperAdminAdmins();
      return;
    }
    try {
      if (action === 'delete') {
        const admin = superAdminAdmins.find(item => item.id === adminId);
        if (!confirm(`Delete admin "${admin?.username || ''}"? Existing reports will be retained.`)) return;
        await api('superadmin/admins/' + encodeURIComponent(adminId), 'DELETE');
        if (editingSuperAdminAdminId === adminId) editingSuperAdminAdminId = null;
        showSuperAdminFeedback('superAdminAdminFeedback', 'Admin deleted. Existing reports were retained.');
      } else {
        const username = row.querySelector('.superadmin-admin-username').value.trim();
        const password = row.querySelector('.superadmin-admin-password').value;
        await api('superadmin/admins/' + encodeURIComponent(adminId), 'PUT', {
          username,
          password: password || null
        });
        editingSuperAdminAdminId = null;
        showSuperAdminFeedback('superAdminAdminFeedback', 'Admin credentials updated.');
      }
      await openSuperAdminWorkspace();
    } catch (e) {
      showSuperAdminFeedback('superAdminAdminFeedback', 'Unable to update admin: ' + e.message, true);
    }
  }

  async function handleSuperAdminCredentialsUpdate(event) {
    event.preventDefault();
    try {
      const result = await api('superadmin/credentials', 'POST', {
        currentPassword: document.getElementById('superAdminCurrentPassword').value,
        username: document.getElementById('superAdminUpdatedUsername').value.trim(),
        password: document.getElementById('superAdminUpdatedPassword').value
      });
      superAdminUsername = result.username;
      sessionStorage.setItem(CONFIG.STORAGE_KEYS.SUPERADMIN_USERNAME, superAdminUsername);
      event.target.reset();
      document.getElementById('superAdminUpdatedUsername').value = superAdminUsername;
      showSuperAdminFeedback('superAdminCredentialsFeedback', 'SuperAdmin credentials updated.');
    } catch (e) {
      showSuperAdminFeedback('superAdminCredentialsFeedback', 'Unable to update credentials: ' + e.message, true);
    }
  }

  function openSuperAdminReport(reportId) {
    const report = superAdminReports.find(item => item.reportId === reportId);
    if (!report) return;
    renderIndividualReport(report);
    showOnlySection('view-report');
  }

  async function handleSuperAdminReportAction(event) {
    const button = event.target.closest('button[data-report-id]');
    if (!button) return;

    const reportId = button.dataset.reportId;
    if (button.classList.contains('btn-superadmin-view-report')) {
      openSuperAdminReport(reportId);
      return;
    }
    if (!button.classList.contains('btn-superadmin-delete-report')) return;

    const report = superAdminReports.find(item => item.reportId === reportId);
    if (!report || !confirm(`Delete the report for "${report.operatorName}" (${report.operatorId})? This cannot be undone.`)) return;

    try {
      await api('superadmin/reports/' + encodeURIComponent(reportId), 'DELETE');
      superAdminReports = superAdminReports.filter(item => item.reportId !== reportId);
      renderSuperAdminReports();
      showSuperAdminFeedback('superAdminReportFeedback', 'Report deleted.');
    } catch (e) {
      showSuperAdminFeedback('superAdminReportFeedback', 'Unable to delete report: ' + e.message, true);
    }
  }

  function clearAdminReferenceCache(clearOperatorState = true) {
    adminDraftSlots = createEmptyAdminDraftSlots();
    adminDraftDirty = false;
    selectedCategory = '';
    sessionStorage.removeItem(CONFIG.STORAGE_KEYS.REFERENCE_CATEGORY);
    adminNgIssueTypes = [];
    adminNgIssueCategory = '';
    adminNgIssueTypesDirty = false;
    adminNgIssueTypesLoaded = false;
    reports = [];
    currentViewedReport = null;
    document.getElementById('referenceCategoryList').replaceChildren();
    document.getElementById('referenceCategorySelect').replaceChildren();
    document.getElementById('ngIssueCategorySelect').replaceChildren();
    renderAdminSetupGrid();
    renderAdminNgIssueTypes();
    if (clearOperatorState) {
      samples = [];
      assessmentIssueTypes = [];
      assessmentCategory = 'Default';
      stopItemTimer();
      activeSession = null;
      clearActiveSessionState();
      document.getElementById('assessmentSampleImg').removeAttribute('src');
      document.getElementById('assessmentImgResolution').textContent = '';
    }
    updateLoginReadinessUI();
  }

  async function endAdminSession(preserveAssessmentContext = false) {
    const token = sessionStorage.getItem(CONFIG.STORAGE_KEYS.ADMIN_SESSION);
    try {
      if (token) await api('admin/logout', 'POST', { preserveAssessmentContext });
    } finally {
      sessionStorage.removeItem(CONFIG.STORAGE_KEYS.ADMIN_SESSION);
      if (!preserveAssessmentContext) sessionStorage.removeItem(CONFIG.STORAGE_KEYS.ASSESSMENT_OWNER);
      isAdminAuthenticated = false;
      adminUser = '';
      reports = [];
      clearAdminReferenceCache(!preserveAssessmentContext);
    }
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
        await loadReferenceCategories();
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

  function updateAssessmentCategoryNotice() {
    const notice = document.getElementById('activeAssessmentCategory');
    const name = document.getElementById('activeAssessmentCategoryName');
    const hasAssessmentOwner = Boolean(sessionStorage.getItem(CONFIG.STORAGE_KEYS.ASSESSMENT_OWNER));
    notice.style.display = hasAssessmentOwner ? 'block' : 'none';
    name.textContent = assessmentCategory;
  }

  /* ==================== ADMIN CREDENTIALS & AUTHENTICATION ==================== */
  function getStoredAdminCredentials(){return adminUser ? {username:adminUser} : null;}

  function openAdminAuthGate() {
    const loginBox = document.getElementById('adminLoginBox');

    document.getElementById('loginAdminError').style.display = 'none';
    loginBox.style.display = 'block';
    document.getElementById('loginAdminUser').value = '';
    document.getElementById('loginAdminPass').value = '';
    showOnlySection('view-admin-auth');
  }

  async function handleAdminLogin(event) {
    event.preventDefault();
    const username = document.getElementById('loginAdminUser').value.trim();
    const password = document.getElementById('loginAdminPass').value;
    try {
      const session = await api('admin/login', 'POST', { username, password });
      clearAdminReferenceCache();
      sessionStorage.setItem(CONFIG.STORAGE_KEYS.ADMIN_SESSION, session.token);
      sessionStorage.removeItem(CONFIG.STORAGE_KEYS.ASSESSMENT_OWNER);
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
    showReferenceWorkspace();
    await switchTab('operator');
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

  function toggleCategoryCreatePanel() {
    const panel = document.getElementById('categoryCreatePanel');
    if (panel.style.display !== 'none') {
      showReferenceWorkspace();
      return;
    }

    document.getElementById('categoryCreateFeedback').textContent = '';
    document.getElementById('newCategoryName').value = '';
    showAdminWorkspace('category');
    document.getElementById('newCategoryName').focus();
  }

  function toggleNgIssuesPanel() {
    const panel = document.getElementById('ngIssuesPanel');
    if (panel.style.display !== 'none') {
      showReferenceWorkspace();
      return;
    }

    showAdminWorkspace('ng-issues');
    document.getElementById('ngIssueCategorySelect').focus();
  }

  function showAdminWorkspace(activeWorkspace) {
    document.getElementById('referenceWorkspace').style.display = activeWorkspace === 'reference' ? 'block' : 'none';
    document.getElementById('adminCredUpdatePanel').style.display = activeWorkspace === 'credentials' ? 'block' : 'none';
    document.getElementById('categoryCreatePanel').style.display = activeWorkspace === 'category' ? 'block' : 'none';
    document.getElementById('ngIssuesPanel').style.display = activeWorkspace === 'ng-issues' ? 'block' : 'none';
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
      const savedSession = {
        ...activeSession,
        trial1Sequence: activeSession.trial1Sequence.map(sample => sample.sampleId),
        trial2Sequence: activeSession.trial2Sequence.map(sample => sample.sampleId)
      };
      sessionStorage.setItem(CONFIG.STORAGE_KEYS.ACTIVE_SESSION, JSON.stringify(savedSession));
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
      if (saved && ['IN_PROGRESS', 'TRIAL_1_DONE', 'TRIAL_2_DONE'].includes(saved.status) && ReferenceVault.isConfigured()) {
        const progress = saved.status === 'TRIAL_2_DONE'
          ? 'Trials complete; enter conducted-by name'
          : saved.status === 'TRIAL_1_DONE'
            ? 'Trial 1 complete; ready for Trial 2'
            : `Trial ${saved.currentTrial}, Sample ${saved.currentIndex + 1} of ${CONFIG.TOTAL_SAMPLES}`;
        document.getElementById('resumeSessionText').textContent =
          `Operator: ${saved.operatorName} (${saved.operatorId}) — ${progress}`;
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
      const samplesById = new Map(ReferenceVault.getOperatorSamples().map(sample => [sample.sampleId, sample]));
      const restoreSequence = sequence => {
        if (!Array.isArray(sequence)) throw new Error('Saved sample sequence is invalid.');
        return sequence.map(item => {
          const sampleId = typeof item === 'number' ? item : item?.sampleId;
          const sample = samplesById.get(sampleId);
          if (!sample) throw new Error(`Saved sample ${sampleId} is no longer available.`);
          return sample;
        });
      };
      activeSession.trial1Sequence = restoreSequence(activeSession.trial1Sequence);
      activeSession.trial2Sequence = restoreSequence(activeSession.trial2Sequence);
      activeSession.categoryName = activeSession.categoryName || assessmentCategory;
      if (activeSession.categoryName !== assessmentCategory) {
        throw new Error('The saved assessment category does not match the locked category.');
      }
      assessmentCategory = activeSession.categoryName || 'Default';
      setNavLocked(true);
      if (activeSession.status === 'TRIAL_2_DONE') {
        document.getElementById('conductedByName').value = activeSession.conductedBy || '';
        showOnlySection('view-conducted-by');
      } else if (activeSession.status === 'TRIAL_1_DONE') {
        showOnlySection('view-trial-complete');
      } else {
        showOnlySection('view-assessment');
        loadCurrentSampleItem();
      }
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
  
  async function handleOperatorLogin(event) {
    event.preventDefault();
    if (!ReferenceVault.isConfigured()) {
      alert('Master Reference Bank is not configured yet.');
      return;
    }

    if (!sessionStorage.getItem(CONFIG.STORAGE_KEYS.ASSESSMENT_OWNER)) {
      alert('Sign in as the responsible Admin before starting an assessment. Its report will only be visible to that Admin.');
      await switchTab('admin-setup');
      return;
    }

    try {
      const owner = await api('assessment-owner');
      assessmentCategory = owner.categoryName || 'Default';
    } catch (e) {
      if (e.message.endsWith(': 401')) {
        sessionStorage.removeItem(CONFIG.STORAGE_KEYS.ASSESSMENT_OWNER);
        isAdminAuthenticated = false;
        adminUser = '';
        clearAdminReferenceCache();
        alert('Admin assessment access expired. Please sign in again before starting an assessment.');
        await switchTab('admin-setup');
      } else {
        alert('Unable to verify Admin sign-in: ' + e.message);
      }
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
      conductedBy: '',
      categoryName: assessmentCategory,
      status: 'READY',
      currentTrial: 1,
      currentIndex: 0,
      trial1Sequence: baseSamples,
      trial2Sequence: shuffleSamples(baseSamples),
      trial1Responses: [],
      trial2Responses: []
    };

    document.getElementById('instrOperatorTag').textContent = `${name} (${empId})`;
    document.getElementById('conductedByName').value = '';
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
    drawer.style.display = 'none';
    const issueTypeSelect = document.getElementById('operatorNgIssueType');
    issueTypeSelect.value = '';
    issueTypeSelect.disabled = false;
    document.getElementById('btnConfirmNg').disabled = false;
    document.getElementById('btnSkipNgIssueType').disabled = false;
    document.getElementById('btnCancelNg').disabled = false;
  }

  function openNgRemarkDrawer() {
    if (!activeSession || isTransitionLocked) return;
    document.getElementById('decisionButtonsContainer').style.display = 'none';
    const drawer = document.getElementById('ngRemarkDrawer');
    document.getElementById('operatorNgIssueType').value = '';
    drawer.style.display = 'block';
    document.getElementById('operatorNgIssueType').focus();
  }

  function cancelNgRemarkDrawer() {
    if (!activeSession || isTransitionLocked) return;
    document.getElementById('ngRemarkDrawer').style.display = 'none';
    document.getElementById('operatorNgIssueType').value = '';
    document.getElementById('decisionButtonsContainer').style.display = 'grid';
  }

  function confirmNgDecision(skipIssueType = false) {
    const selectedIssue = skipIssueType ? '' : document.getElementById('operatorNgIssueType').value;
    submitSampleDecision('NG', selectedIssue);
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
          const selectedIssue = document.getElementById('operatorNgIssueType').value;
          submitSampleDecision('NG', selectedIssue);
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

  function submitSampleDecision(decision, issueType = '') {
    if (!activeSession || isTransitionLocked) return;
    isTransitionLocked = true;
    stopItemTimer();

    document.getElementById('btnDecisionOK').disabled = true;
    document.getElementById('btnDecisionNG').disabled = true;
    document.getElementById('btnConfirmNg').disabled = true;
    document.getElementById('btnSkipNgIssueType').disabled = true;
    document.getElementById('btnCancelNg').disabled = true;
    document.getElementById('operatorNgIssueType').disabled = true;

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
      ngDescription: decision === 'NG' ? (issueType || '').trim() : '',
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
        activeSession.status = 'TRIAL_2_DONE';
        saveActiveSessionState();
        setTimeout(() => showOnlySection('view-conducted-by'), 180);
      }
    }
  }

  function handleConductedBySubmit(event) {
    event.preventDefault();
    if (!activeSession || activeSession.status !== 'TRIAL_2_DONE') return;
    const conductedBy = document.getElementById('conductedByName').value.trim();
    if (!conductedBy) {
      alert('Please enter the name of the person who conducted the assessment.');
      return;
    }
    activeSession.conductedBy = conductedBy;
    saveActiveSessionState();
    completeFullAssessment();
  }

  async function completeFullAssessment(){try{const result=await api('assessments','POST',activeSession);clearActiveSessionState();activeSession=null;setNavLocked(false);renderOperatorResult(result);showOnlySection('view-report');}catch(e){if(confirm('Report submission failed: '+e.message+'. Retry?'))completeFullAssessment();}}

  function getStoredReports(){return reports;}

  function renderOperatorResult(result) {
    currentViewedReport = null;
    document.getElementById('reportViewTitle').textContent = 'Assessment Result';
    document.getElementById('reportAdminDetails').style.display = 'none';
    document.getElementById('reportExportControls').style.display = 'none';
    document.getElementById('superAdminReportOwnerRow').style.display = 'none';
    const conductedBy = document.getElementById('resultConductedBy');
    conductedBy.textContent = `Conducted by: ${result.conductedBy}`;
    conductedBy.style.display = 'block';
    const category = document.getElementById('resultCategoryName');
    category.textContent = `Category: ${result.categoryName || assessmentCategory}`;
    category.style.display = 'block';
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
    document.getElementById('resultConductedBy').style.display = 'none';
    document.getElementById('resultCategoryName').style.display = 'none';
    const ownerRow = document.getElementById('superAdminReportOwnerRow');
    const viewingAsSuperAdmin = Boolean(sessionStorage.getItem(CONFIG.STORAGE_KEYS.SUPERADMIN_SESSION));
    ownerRow.style.display = viewingAsSuperAdmin ? 'table-row' : 'none';
    if (viewingAsSuperAdmin) {
      document.getElementById('repAdminUsername').textContent = getSuperAdminNameForReport(report);
    }
    const isPass = report.overall.verdict === 'PASS';

    const banner = document.getElementById('reportVerdictBanner');
    banner.className = 'verdict-banner ' + (isPass ? 'verdict-pass' : 'verdict-fail');
    document.getElementById('repVerdictBadge').textContent = `Result: ${report.overall.verdict}`;

    document.getElementById('repOpName').textContent = report.operatorName;
    document.getElementById('repOpId').textContent = report.operatorId;
    document.getElementById('repDateTime').textContent = new Date(report.completedAt).toLocaleString();
    document.getElementById('repConductedBy').textContent = report.conductedBy || '-';
    document.getElementById('repCategoryName').textContent = report.categoryName || 'Default';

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
    if (sessionStorage.getItem(CONFIG.STORAGE_KEYS.SUPERADMIN_SESSION)) {
      switchTab('superadmin');
    } else {
      switchTab('operator');
    }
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
      ['Category', r.categoryName || 'Default'],
      ['Conducted By', r.conductedBy || ''],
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
      ['Scoring Rule', 'Evaluation status (CORRECT / WRONG) is determined strictly by the OK / NG classification match. Reference defect descriptions and selected issue types are displayed for reference only.'],
      [
        'Sample #',
        'Ref. Standard & Reference Defect',
        'Trial 1 Answer & Issue Type',
        'Trial 1 Result',
        'Trial 1 Time',
        'Trial 2 Answer & Issue Type',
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
    exportReportsSummaryCSV(getStoredReports(), false);
  }

  function exportSuperAdminReportsCSV() {
    exportReportsSummaryCSV(superAdminReports, true);
  }

  function exportReportsSummaryCSV(reports, includeAdmin) {
    if (!reports.length) {
      alert('No assessment reports available to export.');
      return;
    }

    const exportDate = new Date();
    const lines = [
      ['PADGET ELECTRONICS - DIGITAL GRR – VISUAL INSPECTION SYSTEM'],
      [includeAdmin ? 'All Admin Reports – Consolidated Summary' : 'Operator GRR Assessment Reports Dashboard – Consolidated Summary'],
      ['Export Date & Time', exportDate.toLocaleString(), 'Passing Criterion', '>= 80.0% Overall (>= 48 / 60 Correct)'],
      [],
      [
        'Date & Time',
        ...(includeAdmin ? ['Admin Account'] : []),
        'Employee Name',
        'Employee ID',
        'Category',
        'Conducted By',
        'Trial 1',
        'Trial 2',
        'Overall Accuracy',
        'Avg. Time',
        'Result'
      ]
    ];

    reports.forEach(r => {
      const row = [
        new Date(r.completedAt).toLocaleString(),
        r.operatorName,
        r.operatorId,
        r.categoryName || 'Default',
        r.conductedBy || '',
        `${r.trial1.accuracy.toFixed(1)}% (${r.trial1.correct}/30)`,
        `${r.trial2.accuracy.toFixed(1)}% (${r.trial2.correct}/30)`,
        `${r.overall.overallAccuracy.toFixed(1)}% (${r.overall.totalCorrect}/60)`,
        `${r.overall.overallAvgTime.toFixed(1)}s`,
        r.overall.verdict
      ];
      if (includeAdmin) row.splice(1, 0, getSuperAdminNameForReport(r));
      lines.push(row);
    });

    const exportName = includeAdmin ? 'GRR_All_Admin_Reports' : 'GRR_All_Operator_Reports';
    downloadCSV(lines, `${exportName}_${exportDate.toISOString().slice(0, 10)}.csv`);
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
  async function loadReferenceCategories(preferredCategory, forceIssueReload = false, preferredIssueCategory = '') {
    const categories = await api('admin/categories');
    const selector = document.getElementById('referenceCategorySelect');
    const issueCategorySelector = document.getElementById('ngIssueCategorySelect');
    const savedCategory = sessionStorage.getItem(CONFIG.STORAGE_KEYS.REFERENCE_CATEGORY);
    const requestedCategory = preferredCategory || savedCategory || selectedCategory;
    const previousIssueCategory = adminNgIssueCategory;
    selectedCategory = categories.includes(requestedCategory) ? requestedCategory : (categories[0] || '');
    selector.innerHTML = '';
    issueCategorySelector.innerHTML = '';
    if (!categories.length) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = 'Create a category first';
      selector.appendChild(option);
      issueCategorySelector.appendChild(option.cloneNode(true));
    }
    categories.forEach(categoryName => {
      [selector, issueCategorySelector].forEach(categorySelector => {
        const option = document.createElement('option');
        option.value = categoryName;
        option.textContent = categoryName;
        categorySelector.appendChild(option);
      });
    });
    selector.value = selectedCategory;
    if (selectedCategory) sessionStorage.setItem(CONFIG.STORAGE_KEYS.REFERENCE_CATEGORY, selectedCategory);
    else sessionStorage.removeItem(CONFIG.STORAGE_KEYS.REFERENCE_CATEGORY);
    if (previousIssueCategory && !categories.includes(previousIssueCategory)) {
      adminNgIssueCategory = '';
      adminNgIssueTypes = [];
      adminNgIssueTypesDirty = false;
      adminNgIssueTypesLoaded = false;
    }
    const requestedIssueCategory = categories.includes(preferredIssueCategory)
      ? preferredIssueCategory
      : (categories.includes(adminNgIssueCategory)
        ? adminNgIssueCategory
        : (categories.includes(selectedCategory) ? selectedCategory : (categories[0] || '')));
    issueCategorySelector.value = requestedIssueCategory;
    issueCategorySelector.disabled = !requestedIssueCategory;
    renderReferenceCategoryList(categories);
    if (forceIssueReload || !adminNgIssueTypesLoaded || previousIssueCategory !== requestedIssueCategory) {
      try {
        await loadAdminNgIssueTypes(requestedIssueCategory);
      } catch (e) {
        issueCategorySelector.value = adminNgIssueCategory;
        if (!adminNgIssueCategory) await loadAdminNgIssueTypes('');
        showNgIssueTypeFeedback('Unable to load issue types: ' + e.message, true);
      }
    } else {
      renderAdminNgIssueTypes();
    }
  }

  function renderReferenceCategoryList(categories) {
    const list = document.getElementById('referenceCategoryList');
    list.innerHTML = '';
    if (!categories.length) {
      const empty = document.createElement('p');
      empty.className = 'reference-category-empty';
      empty.textContent = 'No categories created yet. Select Add Category to create one.';
      list.appendChild(empty);
      return;
    }
    categories.forEach(categoryName => {
      const row = document.createElement('div');
      row.className = 'reference-category-row';

      const label = document.createElement('strong');
      label.textContent = categoryName;
      row.appendChild(label);
      if (categoryName === selectedCategory) {
        const selected = document.createElement('span');
        selected.textContent = 'Images Selected';
        selected.style.marginLeft = '8px';
        selected.style.color = 'var(--text-muted)';
        row.firstChild.appendChild(selected);
      }

      const actions = document.createElement('div');
      actions.className = 'reference-category-actions';
      ['Edit', 'Delete'].forEach(actionName => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = actionName === 'Delete' ? 'btn btn-danger' : 'btn btn-outline';
        button.textContent = actionName;
        button.dataset.categoryAction = actionName.toLowerCase();
        button.dataset.categoryName = categoryName;
        actions.appendChild(button);
      });

      row.appendChild(actions);
      list.appendChild(row);
    });
  }

  function showNgIssueTypeFeedback(message, isError = false) {
    const feedback = document.getElementById('ngIssueTypeFeedback');
    feedback.className = isError ? 'alert alert-danger' : 'alert alert-success';
    feedback.textContent = message;
    feedback.style.display = 'block';
  }

  async function loadAdminNgIssueTypes(categoryName) {
    const input = document.getElementById('newNgIssueType');
    const addButton = document.getElementById('btnAddNgIssueType');
    const saveButton = document.getElementById('btnSaveNgIssueTypes');
    if (!categoryName) {
      adminNgIssueCategory = '';
      adminNgIssueTypes = [];
      adminNgIssueTypesDirty = false;
      adminNgIssueTypesLoaded = true;
      input.value = '';
      input.disabled = true;
      addButton.disabled = true;
      saveButton.disabled = true;
      renderAdminNgIssueTypes();
      return;
    }

    const categoryQuery = '?categoryName=' + encodeURIComponent(categoryName);
    const issueTypes = await api('admin/category-issues' + categoryQuery);
    adminNgIssueCategory = categoryName;
    adminNgIssueTypes = issueTypes;
    adminNgIssueTypesDirty = false;
    adminNgIssueTypesLoaded = true;
    input.value = '';
    input.disabled = false;
    addButton.disabled = false;
    saveButton.disabled = false;
    document.getElementById('ngIssueCategorySelect').value = categoryName;
    document.getElementById('ngIssueTypeFeedback').style.display = 'none';
    renderAdminNgIssueTypes();
  }

  function renderAdminNgIssueTypes() {
    const list = document.getElementById('adminNgIssueTypesList');
    list.innerHTML = '';
    if (!adminNgIssueCategory) {
      list.textContent = 'Create a category before adding issue types.';
      return;
    }
    if (!adminNgIssueTypes.length) {
      list.textContent = 'No issue types added for this category yet.';
      return;
    }

    adminNgIssueTypes.forEach((issueType, index) => {
      const row = document.createElement('div');
      row.className = 'ng-issue-type-row';
      const label = document.createElement('span');
      label.textContent = issueType;
      const actions = document.createElement('div');
      actions.className = 'ng-issue-type-actions';
      [
        { action: 'edit', label: 'Edit' },
        { action: 'remove', label: 'Remove' }
      ].forEach(({ action, label: buttonLabel }) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn btn-outline';
        button.textContent = buttonLabel;
        button.dataset.issueTypeAction = action;
        button.dataset.issueTypeIndex = String(index);
        actions.appendChild(button);
      });
      row.append(label, actions);
      list.appendChild(row);
    });
  }

  function addAdminNgIssueType() {
    const input = document.getElementById('newNgIssueType');
    const issueType = input.value.trim();
    if (!issueType) {
      showNgIssueTypeFeedback('Enter an NG issue type first.', true);
      return;
    }
    if (issueType.length > 120) {
      showNgIssueTypeFeedback('Issue types must be 120 characters or fewer.', true);
      return;
    }
    if (adminNgIssueTypes.length >= 50) {
      showNgIssueTypeFeedback('A category can have at most 50 issue types.', true);
      return;
    }
    if (adminNgIssueTypes.some(existing => existing.toLowerCase() === issueType.toLowerCase())) {
      showNgIssueTypeFeedback('That issue type is already in this category.', true);
      return;
    }

    adminNgIssueTypes.push(issueType);
    adminNgIssueTypesDirty = true;
    input.value = '';
    document.getElementById('ngIssueTypeFeedback').style.display = 'none';
    renderAdminNgIssueTypes();
  }

  function removeAdminNgIssueType(event) {
    const button = event.target.closest('button[data-issue-type-index]');
    if (!button) return;
    const index = Number(button.dataset.issueTypeIndex);
    if (button.dataset.issueTypeAction === 'edit') {
      const requestedIssueType = prompt('Edit NG issue type:', adminNgIssueTypes[index]);
      if (requestedIssueType === null) return;
      const issueType = requestedIssueType.trim();
      if (!issueType) {
        showNgIssueTypeFeedback('NG issue type cannot be empty.', true);
        return;
      }
      if (issueType.length > 120) {
        showNgIssueTypeFeedback('Issue types must be 120 characters or fewer.', true);
        return;
      }
      if (adminNgIssueTypes.some((existing, currentIndex) =>
        currentIndex !== index && existing.toLowerCase() === issueType.toLowerCase())) {
        showNgIssueTypeFeedback('That issue type is already in this category.', true);
        return;
      }
      adminNgIssueTypes[index] = issueType;
    } else if (button.dataset.issueTypeAction === 'remove') {
      adminNgIssueTypes.splice(index, 1);
    } else {
      return;
    }
    adminNgIssueTypesDirty = true;
    renderAdminNgIssueTypes();
  }

  async function saveAdminNgIssueTypes() {
    if (!adminNgIssueCategory) {
      showNgIssueTypeFeedback('Select a category before configuring issue types.', true);
      return false;
    }

    try {
      const savedIssueTypes = await api('admin/category-issues', 'PUT', {
        categoryName: adminNgIssueCategory,
        issueTypes: adminNgIssueTypes
      });
      adminNgIssueTypes = savedIssueTypes;
      adminNgIssueTypesDirty = false;
      renderAdminNgIssueTypes();
      showNgIssueTypeFeedback(`Saved ${savedIssueTypes.length} issue types for "${adminNgIssueCategory}".`);
      return true;
    } catch (e) {
      showNgIssueTypeFeedback('Unable to save issue types: ' + e.message, true);
      return false;
    }
  }

  async function changeAdminNgIssueCategory(event) {
    const categoryName = event.target.value;
    if (categoryName === adminNgIssueCategory) return;
    if (adminNgIssueTypesDirty &&
        !confirm('Discard unsaved NG issue changes for "' + adminNgIssueCategory + '"?')) {
      event.target.value = adminNgIssueCategory;
      return;
    }

    try {
      await loadAdminNgIssueTypes(categoryName);
    } catch (e) {
      event.target.value = adminNgIssueCategory;
      showNgIssueTypeFeedback('Unable to load issue types: ' + e.message, true);
    }
  }

  function showCategoryManagementFeedback(message, isError = false) {
    const feedback = document.getElementById('categoryManagementFeedback');
    feedback.className = isError ? 'alert alert-danger' : 'alert alert-success';
    feedback.textContent = message;
    feedback.style.display = 'block';
  }

  async function editReferenceCategory(currentCategoryName) {
    const requestedName = prompt('Edit category name:', currentCategoryName);
    if (requestedName === null) return;
    const newCategoryName = requestedName.trim();
    if (!newCategoryName || newCategoryName === currentCategoryName) return;

    const editingSelectedCategory = selectedCategory === currentCategoryName;
    const editingNgIssueCategory = adminNgIssueCategory === currentCategoryName;
    if (((editingSelectedCategory && adminDraftDirty) ||
        (editingNgIssueCategory && adminNgIssueTypesDirty)) &&
        !confirm('Discard unsaved changes to this category before renaming it?')) return;

    try {
      await api('admin/categories', 'PUT', { currentCategoryName, newCategoryName });
      if (editingSelectedCategory) {
        selectedCategory = newCategoryName;
        sessionStorage.setItem(CONFIG.STORAGE_KEYS.REFERENCE_CATEGORY, selectedCategory);
      }
      await loadReferenceCategories(
        selectedCategory,
        editingNgIssueCategory,
        editingNgIssueCategory ? newCategoryName : ''
      );
      if (editingSelectedCategory) await loadMasterReferenceBank();
      showCategoryManagementFeedback(`Category renamed to "${newCategoryName}".`);
    } catch (e) {
      showCategoryManagementFeedback('Unable to rename category: ' + e.message, true);
    }
  }

  async function deleteReferenceCategory(categoryName) {
    const deletingSelectedCategory = selectedCategory === categoryName;
    const deletingNgIssueCategory = adminNgIssueCategory === categoryName;
    const warning = ((deletingSelectedCategory && adminDraftDirty) ||
      (deletingNgIssueCategory && adminNgIssueTypesDirty))
      ? ' This will also discard its unsaved changes.'
      : '';
    if (!confirm(`Delete category "${categoryName}" and its saved images? Existing reports will be kept.${warning}`)) return;

    try {
      await api('admin/categories?categoryName=' + encodeURIComponent(categoryName), 'DELETE');
      if (deletingSelectedCategory) {
        selectedCategory = '';
        sessionStorage.removeItem(CONFIG.STORAGE_KEYS.REFERENCE_CATEGORY);
      }
      if (deletingNgIssueCategory) adminNgIssueCategory = '';
      await loadReferenceCategories(selectedCategory, deletingNgIssueCategory);
      if (deletingSelectedCategory) await loadMasterReferenceBank();
      showCategoryManagementFeedback(`Category "${categoryName}" deleted. Existing reports were kept.`);
    } catch (e) {
      showCategoryManagementFeedback('Unable to delete category: ' + e.message, true);
    }
  }

  async function addReferenceCategory(event) {
    event.preventDefault();
    const input = document.getElementById('newCategoryName');
    const categoryName = input.value.trim();
    if (!categoryName) {
      document.getElementById('categoryCreateFeedback').textContent = 'Enter a category name first.';
      return;
    }
    if ((adminDraftDirty || adminNgIssueTypesDirty) &&
        !confirm('Discard unsaved changes to the current category before adding another category?')) return;

    try {
      const result = await api('admin/categories', 'POST', { categoryName });
      await loadReferenceCategories(result.categoryName, true, result.categoryName);
      await loadMasterReferenceBank();
      showReferenceWorkspace();
      showSetupFeedback(`Category "${result.categoryName}" added. Upload and save its 30 images.`);
    } catch (e) {
      document.getElementById('categoryCreateFeedback').textContent = 'Unable to add category: ' + e.message;
    }
  }

  async function changeReferenceCategory(event) {
    const nextCategory = event.target.value;
    if (nextCategory === selectedCategory) return;
    if (adminDraftDirty && !confirm('Discard unsaved image changes to the current category?')) {
      event.target.value = selectedCategory;
      return;
    }

    selectedCategory = nextCategory;
    sessionStorage.setItem(CONFIG.STORAGE_KEYS.REFERENCE_CATEGORY, selectedCategory);
    document.getElementById('setupFeedbackAlert').style.display = 'none';
    try {
      await loadMasterReferenceBank();
    } catch (e) {
      showSetupFeedback('Unable to load category images: ' + e.message, true);
    }
  }

  async function loadMasterReferenceBank() {
    if (!selectedCategory) {
      adminDraftSlots = createEmptyAdminDraftSlots();
      adminDraftDirty = false;
      samples = [];
      updateLoginReadinessUI();
      renderAdminSetupGrid();
      return;
    }
    const categoryQuery = '?categoryName=' + encodeURIComponent(selectedCategory);
    const bank = await api('admin/category-bank' + categoryQuery);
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
    samples = bank;
    adminDraftDirty = false;
    updateLoginReadinessUI();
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
    adminDraftDirty = true;
    if (newVal !== 'NG') {
      adminDraftSlots[index].ngDescription = '';
    }
    renderAdminSetupGrid();
  }

  function updateSlotNgDescription(index, descText) {
    adminDraftSlots[index].ngDescription = descText;
    adminDraftDirty = true;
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
      adminDraftDirty = true;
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
    adminDraftDirty = true;
    event.target.value = '';
    renderAdminSetupGrid();
  }

  function clearAdminDraft() {
    if (!confirm('Clear all 30 draft slots?')) return;
    adminDraftSlots = createEmptyAdminDraftSlots();
    adminDraftDirty = true;
    document.getElementById('setupFeedbackAlert').style.display = 'none';
    renderAdminSetupGrid();
  }

  async function saveMasterReferenceConfig() {
    const uploadedCount = adminDraftSlots.filter(s => Boolean(s.imageData)).length;
    const okCount = adminDraftSlots.filter(s => s.standard === 'OK').length;
    const ngCount = adminDraftSlots.filter(s => s.standard === 'NG').length;

    if (uploadedCount !== 30 || okCount !== 15 || ngCount !== 15) {
      showSetupFeedback('Save blocked: exactly 30 images (15 OK and 15 NG) are required for this category.', true);
      return false;
    }

    try {
      await ReferenceVault.saveToStorage(selectedCategory, adminDraftSlots);
      adminDraftDirty = false;
      samples = adminDraftSlots.map((slot, index) => ({
        sampleId: index + 1,
        label: `Sample #${String(index + 1).padStart(2, '0')}`,
        imageData: slot.imageData,
        standard: slot.standard,
        ngDescription: slot.ngDescription
      }));
      updateLoginReadinessUI();
      showSetupFeedback(`30 reference images saved for "${selectedCategory}". Lock Admin to assess this category.`);
      return true;
    } catch (e) {
      showSetupFeedback('Unable to save images: ' + e.message, true);
      return false;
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
    adminDraftDirty = true;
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
        r.operatorId.toLowerCase().includes(search) ||
        (r.categoryName || 'Default').toLowerCase().includes(search) ||
        (r.conductedBy || '').toLowerCase().includes(search);
      const matchesStatus = statusFilter === 'ALL' || r.overall.verdict === statusFilter;
      return matchesText && matchesStatus;
    });

    if (!filtered.length) {
      tbody.innerHTML = `<tr><td colspan="11" style="text-align:center; color:var(--text-muted); padding:20px;">No operator GRR assessment records found.</td></tr>`;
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
            <td>${escapeHtml(r.categoryName || 'Default')}</td>
            <td>${escapeHtml(r.conductedBy || '')}</td>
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
    document.addEventListener('click', event => {
      const button = event.target.closest('button[data-password-toggle]');
      if (button) togglePasswordVisibility(button);
    });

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
    document.getElementById('conductedByForm').addEventListener('submit', handleConductedBySubmit);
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
    document.getElementById('btnSkipNgIssueType').addEventListener('click', () => confirmNgDecision(true));
    document.getElementById('btnCancelNg').addEventListener('click', cancelNgRemarkDrawer);

    // Report Actions
    document.getElementById('btnExportIndividualCSV').addEventListener('click', exportIndividualReportCSV);
    document.getElementById('btnPrintReport').addEventListener('click', () => window.print());
    document.getElementById('btnFinishReport').addEventListener('click', finishAndReturnHome);
    document.getElementById('filterMismatchesOnly').addEventListener('change', renderSampleComparisonTable);

    // Admin Auth & Credentials
    document.getElementById('adminLoginForm').addEventListener('submit', handleAdminLogin);
    document.getElementById('superAdminLoginForm').addEventListener('submit', handleSuperAdminLogin);
    document.getElementById('btnSuperAdminSignOut').addEventListener('click', handleSuperAdminSignOut);
    document.querySelectorAll('[data-superadmin-panel]').forEach(button => {
      button.addEventListener('click', () => showSuperAdminPanel(button.dataset.superadminPanel));
    });
    document.getElementById('btnToggleSuperAdminCreate').addEventListener('click', () => {
      const form = document.getElementById('superAdminCreateForm');
      setSuperAdminCreateFormVisible(form.style.display === 'none');
    });
    document.getElementById('superAdminCreateForm').addEventListener('submit', handleSuperAdminCreateAdmin);
    document.getElementById('superAdminAdminTableBody').addEventListener('click', handleSuperAdminAdminAction);
    document.getElementById('superAdminCredentialsForm').addEventListener('submit', handleSuperAdminCredentialsUpdate);
    document.getElementById('superAdminReportSearch').addEventListener('input', renderSuperAdminReports);
    document.getElementById('superAdminReportAdminFilter').addEventListener('change', renderSuperAdminReports);
    document.getElementById('superAdminReportResultFilter').addEventListener('change', renderSuperAdminReports);
    document.getElementById('superAdminReportDueFilter').addEventListener('change', renderSuperAdminReports);
    document.getElementById('superAdminReportSort').addEventListener('change', renderSuperAdminReports);
    document.getElementById('btnExportSuperAdminReports').addEventListener('click', exportSuperAdminReportsCSV);
    document.getElementById('superAdminReportTableBody').addEventListener('click', handleSuperAdminReportAction);
    window.addEventListener('pagehide', () => {
      const token = sessionStorage.getItem(CONFIG.STORAGE_KEYS.SUPERADMIN_SESSION);
      if (!token) return;
      sessionStorage.removeItem(CONFIG.STORAGE_KEYS.SUPERADMIN_SESSION);
      sessionStorage.removeItem(CONFIG.STORAGE_KEYS.SUPERADMIN_USERNAME);
      document.getElementById('superAdminCreateForm').reset();
      setSuperAdminCreateFormVisible(false);
      document.getElementById('superAdminCredentialsForm').reset();
      fetch('/api/superadmin/logout', {
        method: 'POST',
        headers: { 'X-SuperAdmin-Session': token },
        keepalive: true
      }).then(response => {
        if (!response.ok && response.status !== 401) {
          console.error('Unable to revoke SuperAdmin session during page exit:', response.status);
        }
      }).catch(error => console.error('Unable to revoke SuperAdmin session during page exit:', error));
    });
    window.addEventListener('pageshow', () => {
      const superAdminView = document.getElementById('view-superadmin');
      if (superAdminView.classList.contains('active') && !sessionStorage.getItem(CONFIG.STORAGE_KEYS.SUPERADMIN_SESSION)) {
        showSuperAdminLogin();
      }
    });
    document.querySelectorAll('.btn-back-operator').forEach(btn => {
      btn.addEventListener('click', () => switchTab('operator'));
    });
    document.querySelectorAll('.btn-lock-admin').forEach(btn => {
      btn.addEventListener('click', lockAdminSession);
    });
    document.getElementById('btnToggleCredPanel').addEventListener('click', toggleCredentialUpdatePanel);
    document.getElementById('btnToggleCategoryPanel').addEventListener('click', toggleCategoryCreatePanel);
    document.getElementById('btnToggleNgIssuesPanel').addEventListener('click', toggleNgIssuesPanel);
    document.getElementById('btnCloseCredPanel').addEventListener('click', showReferenceWorkspace);
    document.getElementById('btnCloseCategoryPanel').addEventListener('click', showReferenceWorkspace);
    document.getElementById('newCategoryForm').addEventListener('submit', addReferenceCategory);
    document.getElementById('adminUpdateCredsForm').addEventListener('submit', handleAdminUpdateCredentials);
    document.getElementById('referenceCategoryList').addEventListener('click', event => {
      const button = event.target.closest('button[data-category-action]');
      if (!button) return;
      if (button.dataset.categoryAction === 'edit') editReferenceCategory(button.dataset.categoryName);
      if (button.dataset.categoryAction === 'delete') deleteReferenceCategory(button.dataset.categoryName);
    });

    // Admin Reference Setup Actions
    document.getElementById('btnLoadDemoData').addEventListener('click', () => {
      showReferenceWorkspace();
      loadDemoPCBDataset();
    });
    document.getElementById('referenceCategorySelect').addEventListener('change', changeReferenceCategory);
    document.getElementById('ngIssueCategorySelect').addEventListener('change', changeAdminNgIssueCategory);
    document.getElementById('btnAddNgIssueType').addEventListener('click', addAdminNgIssueType);
    document.getElementById('newNgIssueType').addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        addAdminNgIssueType();
      }
    });
    document.getElementById('adminNgIssueTypesList').addEventListener('click', removeAdminNgIssueType);
    document.getElementById('btnSaveNgIssueTypes').addEventListener('click', saveAdminNgIssueTypes);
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
    const signOutError = await clearSuperAdminSession(false);
    if (signOutError) console.error('Unable to revoke SuperAdmin session during page startup:', signOutError);
    bindAllEvents();
    try { await refresh(); } catch(e) { alert(e.message); }
    renderAdminSetupGrid();
    updateAssessmentCategoryNotice();
    updateLoginReadinessUI();
    checkForInterruptedSession();
  });
})();
