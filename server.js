const express = require('express');
const cors = require('cors');
const fetch = require('node-fetch');
const cheerio = require('cheerio');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ─── Helpers ────────────────────────────────────────────────

/**
 * Resolve a shortened Google Forms URL (forms.gle/...) to the full URL
 */
async function resolveFormUrl(url) {
  url = url.trim();

  // Normalize: strip query params and ensure /viewform
  if (url.includes('docs.google.com/forms')) {
    const base = url.split('?')[0];
    return base.endsWith('/viewform') ? base : base.replace(/\/?$/, '/viewform');
  }

  // Follow redirects for shortened URLs
  const res = await fetch(url, { redirect: 'follow' });
  const finalUrl = res.url.split('?')[0];
  return finalUrl.endsWith('/viewform') ? finalUrl : finalUrl.replace(/\/?$/, '/viewform');
}

/**
 * Extract the form ID from a Google Forms viewform URL
 */
function extractFormId(viewformUrl) {
  const match = viewformUrl.match(/\/d\/e\/([^/]+)\//);
  return match ? match[1] : null;
}

/**
 * Question types in the FB_PUBLIC_LOAD_DATA_ array
 */
const QUESTION_TYPES = {
  0: 'short_text',
  1: 'paragraph',
  2: 'radio',
  3: 'dropdown',
  4: 'checkbox',
  5: 'linear_scale',
  7: 'grid',
  9: 'date',
  10: 'time',
};

/**
 * Parse the FB_PUBLIC_LOAD_DATA_ variable from Google Forms HTML
 */
function parseFbData(html) {
  const match = html.match(/FB_PUBLIC_LOAD_DATA_\s*=\s*(.*?);\s*<\/script>/s);
  if (!match) return null;

  try {
    return JSON.parse(match[1]);
  } catch {
    return null;
  }
}

/**
 * Extract questions from the parsed FB data.
 * Structure: data[1][1] is an array of items (not nested pages).
 * Each item: [0]=itemID, [1]=title, [3]=typeCode, [4]=question data array
 * Question data: [4][n][0]=entryID, [4][n][1]=options, [4][n][2]=required flag
 */
function extractQuestions(fbData) {
  const questions = [];

  // fbData[1][1] contains all form items (questions + section headers)
  const items = fbData[1][1];
  if (!items || !Array.isArray(items)) return questions;

  for (const item of items) {
    if (!Array.isArray(item)) continue;

    const title = item[1]; // question title
    const itemTypeCode = item[3]; // type code is at the item level
    const questionData = item[4]; // question details array

    // Skip section headers and description blocks (no question data)
    if (!questionData || !Array.isArray(questionData) || questionData.length === 0) continue;

    for (const qd of questionData) {
      if (!Array.isArray(qd)) continue;

      const entryId = qd[0]; // entry ID (numeric)
      if (entryId === undefined || entryId === null) continue;

      const typeCode = itemTypeCode !== null && itemTypeCode !== undefined ? itemTypeCode : qd[3];
      const type = QUESTION_TYPES[typeCode] || 'unknown';
      const options = [];

      // Extract options (for radio, checkbox, dropdown, linear scale, etc.)
      if (qd[1] && Array.isArray(qd[1])) {
        for (const opt of qd[1]) {
          if (Array.isArray(opt) && opt[0] !== undefined && opt[0] !== null) {
            options.push(String(opt[0]));
          }
        }
      }

      // For linear scale, extract low/high labels
      let scaleInfo = null;
      if (typeCode === 5 && qd[1] && Array.isArray(qd[1])) {
        const low = qd[1][0] ? String(qd[1][0][0]) : '1';
        const high = qd[1][qd[1].length - 1] ? String(qd[1][qd[1].length - 1][0]) : '5';
        scaleInfo = { low, high };
      }

      questions.push({
        id: entryId,
        entryKey: `entry.${entryId}`,
        title: title ? title.trim() : '(Untitled)',
        type,
        typeCode,
        options,
        scaleInfo,
        required: qd[2] === 1,
      });
    }
  }

  return questions;
}

/**
 * Count the number of pages/sections in the form.
 * Section headers are items without question data (item[4] is null/empty).
 */
function countFormPages(fbData) {
  const items = fbData[1][1];
  if (!items || !Array.isArray(items)) return 1;

  let pageCount = 0;
  for (const item of items) {
    if (!Array.isArray(item)) continue;
    // Section headers have no question data
    if (!item[4] || !Array.isArray(item[4]) || item[4].length === 0) {
      pageCount++;
    }
  }

  // At minimum there's 1 page (even if no explicit section headers)
  return Math.max(pageCount, 1);
}

/**
 * Helper: Choose an item from an array based on weights
 */
function weightedChoice(options, weights) {
  const totalWeight = weights.reduce((sum, w) => sum + w, 0);
  let random = Math.random() * totalWeight;
  for (let i = 0; i < options.length; i++) {
    if (random < weights[i]) return options[i];
    random -= weights[i];
  }
  return options[0];
}

/**
 * Generate a cohesive Respondent Persona with correlated traits
 */
function generateRespondentPersona() {
  // 1. AGE: Below 18 (22%), 18-21 (41%), Others (37% split)
  const ageGroup = weightedChoice(
    ['Below 18', '18-21', '22-25', '26-30', 'Above 30'],
    [22, 41, 15, 12, 10]
  );

  // 2. GENDER: 64% Female, 36% Male
  const gender = weightedChoice(
    ['Female', 'Male', 'Prefer not to say'],
    [64, 36, 0]
  );

  // 3. OCCUPATION
  // Quota: Student (35%), Professional (46%), Others (19% split unevenly)
  const occupation = weightedChoice(
    ['Student', 'Working Professional', 'Self-employed', 'Other'],
    [35, 46, 12, 7]
  );

  // 4. INCOME
  // Quota: 10k-25k (32%), Below 10k (28%), Others (40% split unevenly)
  const income = weightedChoice(
    ['Below ₹10,000', '₹10,000–₹25,000', '₹25,000–₹50,000', 'Above ₹50,000'],
    [28, 32, 25, 15]
  );

  // 5. SOCIAL MEDIA HABITS
  const isYoung = ['Below 18', '18-21', '22-25'].includes(ageGroup);
  const socialUsage = isYoung 
    ? weightedChoice(['More than 4 hours', '2–4 hours', '1–2 hours', 'Less than 1 hour'], [60, 30, 7, 3])
    : weightedChoice(['More than 4 hours', '2–4 hours', '1–2 hours', 'Less than 1 hour'], [10, 30, 40, 20]);

  // Quota: Instagram (68%), Others split unevenly
  const favPlatform = weightedChoice(
    ['Instagram', 'YouTube', 'Facebook', 'Snapchat', 'Others'],
    [68, 15, 10, 5, 2]
  );

  return { ageGroup, gender, occupation, income, isYoung, socialUsage, favPlatform };
}

/**
 * Generate a realistic answer for a question based on the respondent's persona
 */
function generateRealisticAnswer(question, persona) {
  const title = question.title.toLowerCase();

  // --- DEMOGRAPHICS ---
  if (title.includes('age')) return matchBestOption(question.options, persona.ageGroup);
  if (title.includes('gender')) return matchBestOption(question.options, persona.gender);
  if (title.includes('occupation')) return matchBestOption(question.options, persona.occupation);
  if (title.includes('income')) return matchBestOption(question.options, persona.income);
  if (title.includes('usage') || title.includes('how many hours')) return matchBestOption(question.options, persona.socialUsage);
  if (title.includes('platform') || title.includes('most used')) return matchBestOption(question.options, persona.favPlatform);

  // --- LIKERT SCALE (1-5) & ATTITUDE QUESTIONS ---
  if (question.type === 'radio' || question.type === 'linear_scale' || question.type === 'dropdown') {
    const isAgreeScale = question.options.some(opt => opt.toLowerCase().includes('agree'));
    const isLinearScale = question.type === 'linear_scale';
    
    if (isAgreeScale || isLinearScale) {
      // FORCE 80% POSITIVE BIAS (4 or 5)
      // Distribution: 5% (Strongly Disagree), 5% (Disagree), 10% (Neutral), 40% (Agree), 40% (Strongly Agree)
      // This ensures 80% of answers are index 3 or 4 (which are options 4 and 5)
      const positiveWeights = [5, 5, 10, 40, 40];
      return weightedChoice(question.options, scaleWeights(positiveWeights, question.options.length));
    }
  }

  // --- FALLBACK TO RANDOM ---
  return generateRandomAnswer(question);
}

/**
 * Maps a target value (e.g., '18-21') to the closest available option in the form
 */
function matchBestOption(options, target) {
  if (!options || options.length === 0) return '';
  
  // Try exact match first (case-insensitive)
  const exactMatch = options.find(opt => opt.toLowerCase().includes(target.toLowerCase()));
  if (exactMatch) return exactMatch;

  // Partial match fallback
  const partial = target.split(/[^a-zA-Z0-9]/)[0]; // e.g., '18' from '18-21'
  const match = options.find(opt => opt.includes(partial));
  
  return match || options[Math.floor(Math.random() * options.length)];
}

/**
 * Adjusts weights array to match the number of available options
 */
function scaleWeights(weights, targetLen) {
  if (weights.length === targetLen) return weights;
  if (targetLen === 0) return [];
  
  const result = new Array(targetLen).fill(10); // default
  for (let i = 0; i < Math.min(weights.length, targetLen); i++) {
    result[i] = weights[i];
  }
  return result;
}

/**
 * Generate a truly random answer (fallback)
 */
function generateRandomAnswer(question) {
  switch (question.type) {
    case 'radio':
    case 'dropdown':
    case 'linear_scale':
      if (question.options.length > 0) {
        return question.options[Math.floor(Math.random() * question.options.length)];
      }
      return '';

    case 'checkbox':
      if (question.options.length > 0) {
        // Pick 1-3 random options
        const count = Math.floor(Math.random() * Math.min(3, question.options.length)) + 1;
        const shuffled = [...question.options].sort(() => 0.5 - Math.random());
        return shuffled.slice(0, count);
      }
      return [];

    case 'short_text':
      const shortTexts = ['Good', 'Yes', 'No', 'Maybe', 'Not sure', 'Agree', 'OK', 'Fine', 'Great', 'N/A'];
      return shortTexts[Math.floor(Math.random() * shortTexts.length)];

    case 'paragraph':
      const paragraphs = [
        'This is a great initiative. I look forward to participating.',
        'I think this is an interesting topic worth exploring further.',
        'No additional comments at this time.',
        'I appreciate the opportunity to share my thoughts on this subject.',
      ];
      return paragraphs[Math.floor(Math.random() * paragraphs.length)];

    case 'date':
      const d = new Date(2024, Math.floor(Math.random() * 12), Math.floor(Math.random() * 28) + 1);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

    case 'time':
      return `${String(Math.floor(Math.random() * 24)).padStart(2, '0')}:${String(Math.floor(Math.random() * 60)).padStart(2, '0')}`;

    default:
      return '';
  }
}


/**
 * Build the POST body for a single form submission.
 * Includes required Google Forms hidden fields.
 */
function buildSubmissionBody(questions, pageCount) {
  const params = new URLSearchParams();
  const persona = generateRespondentPersona();

  for (const q of questions) {
    const answer = generateRealisticAnswer(q, persona);

    if (q.type === 'checkbox' && Array.isArray(answer)) {
      for (const a of answer) {
        params.append(q.entryKey, a);
      }
    } else {
      params.append(q.entryKey, answer);
    }
  }

  // Generate a unique fbzx tracking number (required by Google Forms)
  const fbzx = '-' + Math.floor(Math.random() * 9e18).toString();

  // Build pageHistory: "0,1,2,...,N" for all pages visited
  const pageHistory = Array.from({ length: pageCount + 1 }, (_, i) => i).join(',');

  // Add required hidden fields — without these, answers are NOT recorded
  params.append('fvv', '1');
  params.append('partialResponse', `[null,null,"${fbzx}"]`);
  params.append('pageHistory', pageHistory);
  params.append('fbzx', fbzx);
  // Generate a random timestamp spread between today and next Thursday
  // (approx 6 days from Friday April 10 to Thursday April 16)
  const now = Date.now();
  const timeUntilThursdayMs = 6 * 24 * 60 * 60 * 1000; 
  const randomOffset = Math.floor(Math.random() * timeUntilThursdayMs);
  const randomTimestamp = now + randomOffset;
  params.append('submissionTimestamp', randomTimestamp.toString());

  return { 
    params, 
    personaDescription: `${persona.ageGroup} ${persona.gender} (${persona.occupation})`
  };
}

// ─── API Routes ─────────────────────────────────────────────

/**
 * POST /api/parse-form
 * Body: { url: "https://forms.gle/..." }
 * Returns: { title, questions: [...] }
 */
app.post('/api/parse-form', async (req, res) => {
  try {
    const { url } = req.body;
    if (!url) {
      return res.status(400).json({ error: 'URL is required' });
    }

    // Resolve the form URL
    const viewformUrl = await resolveFormUrl(url);
    const formId = extractFormId(viewformUrl);

    if (!formId) {
      return res.status(400).json({ error: 'Could not extract Form ID from URL' });
    }

    // Fetch the form HTML
    const response = await fetch(viewformUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      },
    });
    const html = await response.text();

    // Parse the FB_PUBLIC_LOAD_DATA_
    const fbData = parseFbData(html);
    if (!fbData) {
      return res.status(500).json({ error: 'Could not parse form data. The form may require sign-in or be closed.' });
    }

    // Extract form title
    const formTitle = (fbData[1] && fbData[1][8]) || fbData[3] || 'Untitled Form';

    // Extract questions
    const questions = extractQuestions(fbData);

    if (questions.length === 0) {
      return res.status(500).json({ error: 'No questions found in the form.' });
    }

    // Count form pages/sections
    const pageCount = countFormPages(fbData);

    const submitUrl = viewformUrl.replace('/viewform', '/formResponse');

    res.json({
      title: formTitle,
      formId,
      submitUrl,
      questionCount: questions.length,
      pageCount,
      questions,
    });
  } catch (err) {
    console.error('Parse error:', err);
    res.status(500).json({ error: `Failed to parse form: ${err.message}` });
  }
});

/**
 * POST /api/submit-responses
 * Body: { submitUrl, questions, count }
 * Returns: { results: [{ index, success, error? }] }
 */
app.post('/api/submit-responses', async (req, res) => {
  try {
    const { submitUrl, questions, count, pageCount } = req.body;

    if (!submitUrl || !questions || !count) {
      return res.status(400).json({ error: 'submitUrl, questions, and count are required' });
    }

    const results = [];

    for (let i = 0; i < count; i++) {
      try {
        const { params, personaDescription } = buildSubmissionBody(questions, pageCount || 1);

        const response = await fetch(submitUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          },
          body: params.toString(),
        });

        results.push({
          index: i + 1,
          success: response.ok || response.status === 200,
          status: response.status,
          persona: personaDescription
        });
      } catch (err) {
        results.push({
          index: i + 1,
          success: false,
          error: err.message,
        });
      }

      // Small delay to avoid rate limiting
      if (i < count - 1) {
        await new Promise(resolve => setTimeout(resolve, 300));
      }
    }

    const successCount = results.filter(r => r.success).length;
    res.json({
      total: count,
      successful: successCount,
      failed: count - successCount,
      results,
    });
  } catch (err) {
    console.error('Submit error:', err);
    res.status(500).json({ error: `Failed to submit: ${err.message}` });
  }
});

// ─── Start Server ───────────────────────────────────────────

app.listen(PORT, () => {
  console.log(`\n🚀 Google Form Filler running at http://localhost:${PORT}\n`);
});
