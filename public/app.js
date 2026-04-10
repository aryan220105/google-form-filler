// ═══════════════════════════════════════════════════════
// FormFiller — Client-side Logic
// ═══════════════════════════════════════════════════════

const API_BASE = '';

let parsedData = null; // Stores the parsed form data

// ── Parse Form ─────────────────────────────────────────

async function parseForm() {
  const url = document.getElementById('formUrl').value.trim();
  const errorEl = document.getElementById('parseError');
  const btn = document.getElementById('parseBtn');

  errorEl.textContent = '';

  if (!url) {
    errorEl.textContent = 'Please enter a Google Form URL.';
    shakeElement(document.querySelector('.input-wrapper'));
    return;
  }

  if (!url.includes('google.com/forms') && !url.includes('forms.gle')) {
    errorEl.textContent = 'Please enter a valid Google Form URL.';
    shakeElement(document.querySelector('.input-wrapper'));
    return;
  }

  btn.classList.add('loading');
  btn.disabled = true;

  try {
    const res = await fetch(`${API_BASE}/api/parse-form`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    });

    const data = await res.json();

    if (!res.ok) {
      throw new Error(data.error || 'Failed to parse form');
    }

    parsedData = data;
    showPreview(data);
  } catch (err) {
    errorEl.textContent = err.message;
  } finally {
    btn.classList.remove('loading');
    btn.disabled = false;
  }
}

// ── Show Preview ───────────────────────────────────────

function showPreview(data) {
  document.getElementById('formTitle').textContent = data.title;
  document.getElementById('questionCount').textContent = `${data.questionCount} questions detected`;

  const list = document.getElementById('questionsList');
  list.innerHTML = '';

  data.questions.forEach((q, i) => {
    const div = document.createElement('div');
    div.className = 'question-item';
    div.style.animationDelay = `${i * 0.05}s`;

    const typeLabel = formatType(q.type);
    const optionsHtml = q.options.length > 0
      ? `<div class="question-options">${q.options.join(' · ')}</div>`
      : '';

    div.innerHTML = `
      <div class="question-number">${i + 1}</div>
      <div class="question-info">
        <div class="question-title">${escapeHtml(q.title)}</div>
        <div class="question-type">${typeLabel}${q.required ? ' · Required' : ''}</div>
        ${optionsHtml}
      </div>
    `;

    list.appendChild(div);
  });

  document.getElementById('previewSection').classList.remove('hidden');

  // Smooth scroll to preview
  setTimeout(() => {
    document.getElementById('previewSection').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, 100);
}

// ── Start Submitting ───────────────────────────────────

async function startSubmitting() {
  if (!parsedData) return;

  const count = parseInt(document.getElementById('responseCount').value) || 1;
  const submitBtn = document.getElementById('submitBtn');
  const progressSection = document.getElementById('progressSection');
  const statusLog = document.getElementById('statusLog');

  // Disable buttons
  submitBtn.classList.add('loading');
  submitBtn.disabled = true;

  // Show progress section
  progressSection.classList.remove('hidden');
  statusLog.innerHTML = '';
  updateProgress(0, 0, count);

  // Scroll to progress
  setTimeout(() => {
    progressSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, 100);

  addLog('info', `Starting ${count} response submissions...`);

  try {
    const res = await fetch(`${API_BASE}/api/submit-responses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        submitUrl: parsedData.submitUrl,
        questions: parsedData.questions,
        count,
        pageCount: parsedData.pageCount || 1,
      }),
    });

    const data = await res.json();

    if (!res.ok) {
      throw new Error(data.error || 'Submission failed');
    }

    // Animate results coming in
    let successSoFar = 0;
    let failSoFar = 0;

    for (let i = 0; i < data.results.length; i++) {
      const r = data.results[i];

      await sleep(80); // Stagger the visual updates

      if (r.success) {
        successSoFar++;
        addLog('success', `✓ Res #${r.index}: Submitted [Persona: ${r.persona}]`);
      } else {
        failSoFar++;
        addLog('error', `✗ Res #${r.index}: Failed - ${r.error || 'HTTP ' + r.status}`);
      }

      updateProgress(successSoFar, failSoFar, count);
    }

    addLog('info', `──────────────────────────────────`);
    addLog('info', `Done! ${data.successful}/${data.total} responses submitted.`);
  } catch (err) {
    addLog('error', `Error: ${err.message}`);
  } finally {
    submitBtn.classList.remove('loading');
    submitBtn.disabled = false;
    document.getElementById('resetBtn').classList.remove('hidden');
  }
}

// ── Progress Helpers ───────────────────────────────────

function updateProgress(success, fail, total) {
  const pct = Math.round(((success + fail) / total) * 100);

  document.getElementById('successCount').textContent = success;
  document.getElementById('failCount').textContent = fail;
  document.getElementById('totalCount').textContent = `${success + fail}/${total}`;

  const bar = document.getElementById('progressBar');
  bar.style.width = `${Math.max(pct, 8)}%`;
  document.getElementById('progressText').textContent = `${pct}%`;
}

function addLog(type, message) {
  const log = document.getElementById('statusLog');
  const entry = document.createElement('div');
  entry.className = `log-entry log-${type}`;
  entry.textContent = message;
  log.appendChild(entry);
  log.scrollTop = log.scrollHeight;
}

// ── Count Adjuster ─────────────────────────────────────

function adjustCount(delta) {
  const input = document.getElementById('responseCount');
  let val = parseInt(input.value) || 1;
  val = Math.max(1, Math.min(500, val + delta));
  input.value = val;
}

// ── Reset ──────────────────────────────────────────────

function resetApp() {
  parsedData = null;
  document.getElementById('formUrl').value = '';
  document.getElementById('parseError').textContent = '';
  document.getElementById('previewSection').classList.add('hidden');
  document.getElementById('progressSection').classList.add('hidden');
  document.getElementById('resetBtn').classList.add('hidden');
  document.getElementById('responseCount').value = 10;

  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ── Utilities ──────────────────────────────────────────

function formatType(type) {
  const map = {
    short_text: '📝 Short Text',
    paragraph: '📄 Paragraph',
    radio: '🔘 Multiple Choice',
    dropdown: '📋 Dropdown',
    checkbox: '☑️ Checkboxes',
    linear_scale: '📊 Linear Scale',
    grid: '📑 Grid',
    date: '📅 Date',
    time: '🕐 Time',
    unknown: '❓ Unknown',
  };
  return map[type] || type;
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function shakeElement(el) {
  el.style.animation = 'none';
  el.offsetHeight; // trigger reflow
  el.style.animation = 'shake 0.4s ease-out';
  setTimeout(() => { el.style.animation = ''; }, 400);
}

// Add shake keyframes dynamically
const style = document.createElement('style');
style.textContent = `
  @keyframes shake {
    0%, 100% { transform: translateX(0); }
    20% { transform: translateX(-8px); }
    40% { transform: translateX(8px); }
    60% { transform: translateX(-4px); }
    80% { transform: translateX(4px); }
  }
`;
document.head.appendChild(style);

// ── Enter key support ──────────────────────────────────

document.getElementById('formUrl').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') parseForm();
});
