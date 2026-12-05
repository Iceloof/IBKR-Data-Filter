const container = document.createElement('div');

container.style.position = 'fixed';
container.style.top = '180px';
container.style.right = '10px';
container.style.backgroundColor = 'white';
container.style.color = 'black';
container.style.border = '1px solid #ccc';
container.style.padding = '10px';
container.style.zIndex = '999999';
container.style.fontFamily = 'Arial, sans-serif';
container.style.fontSize = '13px';

container.innerHTML = `
  <div style="margin-bottom:6px;">
    <strong>IBKR Fund Downloader</strong>
  </div>

  <input
    type="number"
    id="minYTD"
    placeholder="Min YTD"
    step="any"
    style="width:90px;"
  >

  <button id="filterButton">Filter</button>
  <button id="downloadAllButton">Download All</button>
  <button id="stopButton">Stop</button>
  <button id="saveButton">Save</button>

  <div
    id="ibkrStatus"
    style="margin-top:8px; max-width:400px;"
  >
    Ready
  </div>
`;

document.body.appendChild(container);


/*
 * ============================================================
 * Configuration
 * ============================================================
 */

const PAGE_SIZE = 50;

const CSV_HEADER =
  'Name,Region,Type,ISIN,MinimalInv,YTD\n';


/*
 * ============================================================
 * State
 * ============================================================
 */

let csvData = CSV_HEADER;

let running = false;

let currentPage = 1;

let totalFunds = null;

let totalPages = null;

let downloaded = 0;

let saved = 0;

let skipped = 0;


/*
 * ============================================================
 * UI
 * ============================================================
 */

function setStatus(message) {
  const element =
    document.getElementById('ibkrStatus');

  if (element) {
    element.innerText = message;
  }

  console.log('[IBKR]', message);
}


/*
 * ============================================================
 * CSV
 * ============================================================
 */

function csvValue(value) {
  let text = '';

  try {
    if (
      value !== null &&
      value !== undefined
    ) {
      text = String(value);
    }
  } catch (error) {
    return '';
  }

  if (
    text.includes(',') ||
    text.includes('"') ||
    text.includes('\n') ||
    text.includes('\r')
  ) {
    text =
      '"' +
      text.replace(/"/g, '""') +
      '"';
  }

  return text;
}


function addFund(fund) {
  csvData +=
    csvValue(fund.NAME) + ',' +
    csvValue(fund.FUND_GEO) + ',' +
    csvValue(fund.INVEST_TYPE) + ',' +
    csvValue(fund.ISIN) + ',' +
    csvValue(fund.INITIAL_INVEST) + ',' +
    csvValue(fund.PERF) + '\n';

  saved++;
}


/*
 * ============================================================
 * YTD parser
 * ============================================================
 */

function parseYTD(value) {

  if (
    value === null ||
    value === undefined
  ) {
    return NaN;
  }

  const text =
    String(value).trim();

  if (!text) {
    return NaN;
  }

  if (text.toUpperCase() === 'N/A') {
    return NaN;
  }

  const cleaned =
    text.replace(/[^0-9.-]/g, '');

  if (
    !cleaned ||
    cleaned === '-' ||
    cleaned === '.' ||
    cleaned === '-.'
  ) {
    return NaN;
  }

  const number =
    Number.parseFloat(cleaned);

  return Number.isFinite(number)
    ? number
    : NaN;
}


/*
 * ============================================================
 * API
 * ============================================================
 */

async function getPage(page) {

  const url =
    '/webrest/scanner/funds/funds' +
    '?residency=NZL' +
    '&page=' +
    encodeURIComponent(page);

  const response =
    await fetch(url, {
      method: 'GET',
      credentials: 'include',
      headers: {
        'Accept': 'application/json'
      }
    });

  if (!response.ok) {
    throw new Error(
      `HTTP ${response.status} ${response.statusText}`
    );
  }

  const data =
    await response.json();

  if (!data) {
    throw new Error(
      'Empty API response'
    );
  }

  if (!Array.isArray(data.funds)) {
    throw new Error(
      'API response does not contain funds array'
    );
  }

  return data;
}


/*
 * ============================================================
 * Retry failed page
 * ============================================================
 */

async function getPageWithRetry(
  page,
  maxAttempts = 3
) {

  let lastError;

  for (
    let attempt = 1;
    attempt <= maxAttempts;
    attempt++
  ) {

    try {

      return await getPage(page);

    } catch (error) {

      lastError = error;

      console.error(
        `[IBKR] Page ${page} attempt ` +
        `${attempt}/${maxAttempts} failed:`,
        error
      );

      if (attempt < maxAttempts) {

        setStatus(
          `Page ${page} failed. ` +
          `Retrying (${attempt}/${maxAttempts})...`
        );

        await sleep(2000);
      }
    }
  }

  throw lastError;
}


function sleep(ms) {
  return new Promise(
    resolve =>
      setTimeout(resolve, ms)
  );
}


/*
 * ============================================================
 * Process individual fund
 * ============================================================
 */

function processFund(
  fund,
  mode,
  minYTD
) {

  try {

    if (
      !fund ||
      typeof fund !== 'object'
    ) {
      throw new Error(
        'Invalid fund object'
      );
    }


    /*
     * DOWNLOAD ALL
     *
     * Don't parse fields.
     * Save exactly what API returned.
     *
     * null -> blank CSV field
     */

    if (mode === 'all') {

      addFund(fund);

      return;
    }


    /*
     * FILTER MODE
     */

    if (mode === 'filter') {

      const ytd =
        parseYTD(fund.PERF);

      /*
       * Invalid / N/A YTD:
       * skip this fund only.
       */

      if (!Number.isFinite(ytd)) {

        skipped++;

        console.warn(
          '[IBKR] Invalid YTD, skipping:',
          fund.NAME,
          fund.PERF
        );

        return;
      }


      if (ytd >= minYTD) {
        addFund(fund);
      }

      return;
    }


    throw new Error(
      `Unknown mode: ${mode}`
    );

  } catch (error) {

    skipped++;

    console.error(
      '[IBKR] Error processing fund. Skipping:',
      fund,
      error
    );
  }
}


/*
 * ============================================================
 * Main downloader
 * ============================================================
 */

async function startDownload(
  mode,
  minYTD = null
) {

  if (running) {

    setStatus(
      'A download is already running.'
    );

    return;
  }


  /*
   * Reset
   */

  csvData = CSV_HEADER;

  running = true;

  currentPage = 1;

  totalFunds = null;

  totalPages = null;

  downloaded = 0;

  saved = 0;

  skipped = 0;


  try {

    while (running) {

      setStatus(
        totalPages
          ? `Downloading page ${currentPage}` +
            ` / ${totalPages}...`
          : `Downloading page ${currentPage}...`
      );


      /*
       * Get page
       */

      const data =
        await getPageWithRetry(
          currentPage
        );


      /*
       * Get total count from API
       */

      if (
        totalFunds === null &&
        Number.isFinite(
          Number(data.total)
        )
      ) {

        totalFunds =
          Number(data.total);

        totalPages =
          Math.ceil(
            totalFunds /
            PAGE_SIZE
          );

        console.log(
          `[IBKR] Total funds: ${totalFunds}`
        );

        console.log(
          `[IBKR] Total pages: ${totalPages}`
        );
      }


      /*
       * Empty page
       */

      if (data.funds.length === 0) {

        console.warn(
          `[IBKR] Page ${currentPage} ` +
          'returned zero funds.'
        );

        break;
      }


      /*
       * Process each fund independently
       */

      for (const fund of data.funds) {

        if (!running) {
          break;
        }

        downloaded++;

        processFund(
          fund,
          mode,
          minYTD
        );
      }


      /*
       * User pressed Stop
       */

      if (!running) {
        break;
      }


      /*
       * Progress
       */

      setStatus(
        `Page ${currentPage}` +
        (totalPages
          ? ` / ${totalPages}`
          : '') +
        ` | Read: ${downloaded}` +
        (totalFunds !== null
          ? ` / ${totalFunds}`
          : '') +
        ` | Saved: ${saved}` +
        ` | Skipped: ${skipped}`
      );


      /*
       * Last page according to total
       */

      if (
        totalPages !== null &&
        currentPage >= totalPages
      ) {
        break;
      }


      /*
       * Safety:
       *
       * Normally all non-final pages
       * contain exactly 50 funds.
       *
       * If we don't know total and get
       * fewer than 50, treat as last page.
       */

      if (
        totalPages === null &&
        data.funds.length < PAGE_SIZE
      ) {
        break;
      }


      currentPage++;


      /*
       * Small delay so we don't hammer
       * IBKR with requests.
       */

      await sleep(1000);
    }


    /*
     * User manually stopped
     */

    if (!running) {

      setStatus(
        `Stopped at page ${currentPage}. ` +
        `Read ${downloaded}` +
        (totalFunds !== null
          ? ` / ${totalFunds}`
          : '') +
        `. Saved ${saved}. ` +
        `Skipped ${skipped}.`
      );

      return;
    }


    /*
     * Finished normally
     */

    running = false;


    /*
     * Verify count
     */

    if (
      totalFunds !== null &&
      downloaded !== totalFunds
    ) {

      setStatus(
        `Finished, but count mismatch! ` +
        `IBKR: ${totalFunds}, ` +
        `Downloaded: ${downloaded}, ` +
        `Saved: ${saved}, ` +
        `Skipped: ${skipped}.`
      );

      console.warn(
        '[IBKR] Download count mismatch:',
        {
          totalFunds,
          downloaded,
          saved,
          skipped
        }
      );

    } else {

      setStatus(
        `Complete. ` +
        `Read ${downloaded}` +
        (totalFunds !== null
          ? ` / ${totalFunds}`
          : '') +
        `. Saved ${saved}. ` +
        `Skipped ${skipped}.`
      );
    }


    /*
     * Automatically save
     */

    saveFile();


  } catch (error) {

    running = false;

    console.error(
      '[IBKR] Download stopped because ' +
      'page request failed:',
      error
    );

    setStatus(
      `Download failed at page ` +
      `${currentPage}. ` +
      `${saved} rows are available. ` +
      `Click Save to keep them.`
    );
  }
}


/*
 * ============================================================
 * Save
 * ============================================================
 */

function saveFile() {

  try {

    const blob =
      new Blob(
        [csvData],
        {
          type:
            'text/csv;charset=utf-8;'
        }
      );


    const url =
      URL.createObjectURL(blob);


    const link =
      document.createElement('a');

    link.href = url;

    link.download =
      'IBKR_Funds_NZL.csv';

    document.body.appendChild(link);

    link.click();

    link.remove();


    setTimeout(
      () =>
        URL.revokeObjectURL(url),
      1000
    );


  } catch (error) {

    console.error(
      '[IBKR] CSV save failed:',
      error
    );

    setStatus(
      'CSV save failed. Check console.'
    );
  }
}


/*
 * ============================================================
 * Buttons
 * ============================================================
 */


/*
 * FILTER
 */

document
  .getElementById('filterButton')
  .addEventListener(
    'click',
    () => {

      const value =
        document
          .getElementById('minYTD')
          .value;

      const minYTD =
        Number.parseFloat(value);

      if (
        !Number.isFinite(minYTD)
      ) {

        setStatus(
          'Enter a valid minimum YTD.'
        );

        return;
      }


      startDownload(
        'filter',
        minYTD
      );
    }
  );


/*
 * DOWNLOAD ALL
 */

document
  .getElementById(
    'downloadAllButton'
  )
  .addEventListener(
    'click',
    () => {

      startDownload('all');

    }
  );


/*
 * STOP
 */

document
  .getElementById('stopButton')
  .addEventListener(
    'click',
    () => {

      if (!running) {

        setStatus(
          'No download is running.'
        );

        return;
      }

      running = false;

      setStatus(
        'Stopping...'
      );

    }
  );


/*
 * SAVE CURRENT DATA
 */

document
  .getElementById('saveButton')
  .addEventListener(
    'click',
    () => {

      saveFile();

    }
  );