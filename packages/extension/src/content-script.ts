import { detectAtsByUrl } from './drivers/ats-detector';
import { fillGreenhouseForm } from './drivers/greenhouse';
import { fillLeverForm } from './drivers/lever';
import { JobOpsApi } from './lib/jobops-api';

const API_BASE = 'http://localhost:3005';
const api = new JobOpsApi(API_BASE);

const ATS_FORM_SELECTORS: Record<string, string[]> = {
  greenhouse: ['[data-qa="first-name-field"]', '[data-qa="last-name-field"]', '[data-qa="email-field"]'],
  lever: ['input[name="name"]', 'input[name="email"]'],
};

async function waitForPageStability(): Promise<void> {
  if (document.readyState !== 'complete') {
    await new Promise<void>(resolve => {
      document.addEventListener('readystatechange', () => {
        if (document.readyState === 'complete') resolve();
      }, { once: true });
    });
  }

  return new Promise<void>(resolve => {
    const MAX_WAIT = 10000;
    const STABLE_DELAY = 1500;

    const maxTimer = setTimeout(() => {
      observer.disconnect();
      resolve();
    }, MAX_WAIT);

    let stableTimer: ReturnType<typeof setTimeout>;

    const observer = new MutationObserver(() => {
      clearTimeout(stableTimer);
      stableTimer = setTimeout(() => {
        clearTimeout(maxTimer);
        observer.disconnect();
        resolve();
      }, STABLE_DELAY);
    });

    observer.observe(document.body, { childList: true, subtree: true, attributes: false, characterData: false });

    stableTimer = setTimeout(() => {
      clearTimeout(maxTimer);
      observer.disconnect();
      resolve();
    }, STABLE_DELAY);
  });
}

function checkFormPresence(atsType: string): boolean {
  const selectors = ATS_FORM_SELECTORS[atsType];
  if (!selectors) return false;
  return selectors.some(sel => !!document.querySelector(sel));
}

function extractCustomQuestions(atsType: string): string[] {
  if (atsType === 'greenhouse') {
    return Array.from(document.querySelectorAll<HTMLElement>('[data-qa^="question_"] label'))
      .map(el => el.innerText?.trim()).filter(Boolean);
  }
  if (atsType === 'lever') {
    return Array.from(document.querySelectorAll<HTMLElement>('li.application-question.custom-question .application-label'))
      .map(el => el.innerText?.trim()).filter(Boolean);
  }
  return [];
}

function startConfirmationMonitoring(): void {
  const TIMEOUT_MS = 30000;
  let settled = false;

  function confirm(confirmationId?: string): void {
    if (settled) return;
    settled = true;
    document.dispatchEvent(new CustomEvent('jobops-confirmed', {
      detail: { confirmationId: confirmationId ?? '' },
    }));
  }

  function fallback(): void {
    if (settled) return;
    settled = true;
    document.dispatchEvent(new CustomEvent('jobops-status', {
      detail: { status: 'done', note: 'Please confirm the submission went through' },
    }));
  }

  function checkUrl(): boolean {
    const { pathname } = window.location;
    if (/^\/(confirmation|thank-you|apply\/success)/i.test(pathname)) {
      confirm();
      return true;
    }
    return false;
  }

  function checkDom(): boolean {
    const nativeEl = document.querySelector<HTMLElement>('[data-qa="application-confirmation"]');
    if (nativeEl) {
      confirm();
      return true;
    }

    const text = document.body?.innerText ?? '';
    if (/\b(?:Your application has been submitted|Thank you for applying|Application received)\b/i.test(text)) {
      const m = text.match(/confirmation[:\s#]*([A-Z0-9-]+)/i);
      confirm(m?.[1]);
      return true;
    }

    return false;
  }

  if (checkUrl() || checkDom()) return;

  const observer = new MutationObserver(() => {
    if (checkUrl() || checkDom()) observer.disconnect();
  });
  observer.observe(document.body, { childList: true, subtree: true });

  let lastUrl = location.href;
  const urlPoller = setInterval(() => {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      if (checkUrl()) {
        clearInterval(urlPoller);
        observer.disconnect();
      }
    }
  }, 500);

  setTimeout(() => {
    observer.disconnect();
    clearInterval(urlPoller);
    fallback();
  }, TIMEOUT_MS);
}

async function main() {
  const url = window.location.href;
  const atsType = detectAtsByUrl(url);
  if (atsType === 'unknown') return;

  await waitForPageStability();

  try {
    const prep = await api.prepJob(url, atsType);

    if (prep.hasTailoredPdf && prep.pdfFreshness && api.isPdfStale(prep.pdfFreshness)) {
      console.warn('JobOps: Tailored PDF is stale (>24h). Consider regenerating.');
    }

    window.addEventListener('jobops-fill', async () => {
      const questions = extractCustomQuestions(atsType);
      const payload = await api.buildPayload(prep.job!.id, atsType, questions);

      const filler = atsType === 'greenhouse' ? fillGreenhouseForm : fillLeverForm;
      const { missingFields } = filler({
        first_name: payload.fields.first_name || '',
        last_name: payload.fields.last_name || '',
        email: payload.fields.email || '',
        phone: payload.fields.phone || '',
        linkedin_url: payload.fields.linkedin_url || '',
        current_company: payload.fields.current_company || '',
        cover_letter: payload.cover_letter,
        screening_answers: payload.screening_answers,
        resume_pdf_base64: payload.resume_pdf_base64,
        resume_filename: payload.resume_filename,
      });

      document.dispatchEvent(new CustomEvent('jobops-status', { detail: { status: 'review', missingFields } }));

      startConfirmationMonitoring();
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const friendly = msg.includes('Failed to fetch') || msg.includes('NetworkError')
      ? `JobOps: Can't reach server at ${API_BASE} — is it running?`
      : `JobOps: ${msg}`;
    document.dispatchEvent(new CustomEvent('jobops-status', {
      detail: { status: 'idle', error: friendly }
    }));
  }
}

main().catch(console.error);
