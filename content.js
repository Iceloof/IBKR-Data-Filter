const container = document.createElement('div');

container.style.position = 'fixed';
container.style.top = '180px';
container.style.right = '10px';
container.style.backgroundColor = 'white';
container.style.border = '1px solid #ccc';
container.style.padding = '10px';
container.style.zIndex = '1000';
container.style.color = 'black';

container.innerHTML = `
  <input
    type="number"
    id="minYTD"
    placeholder="Enter min YTD"
    step="any"
  >
  <button id="filterButton">Filter</button>
  <button id="downloadAllButton">Download All</button>
  <button id="stopButton">Stop</button>
  <button id="saveButton">Save</button>
  <div
    id="ibkrDownloadStatus"
    style="margin-top:8px;font-size:12px;"
  >
    Ready
  </div>
`;

document.body.appendChild(container);


/*
 * ============================================================
 * State
 * ============================================================
 */

const CSV_HEADER = 'Name,Region,Type,ISIN,MinimalInv,YTD\n';

let filteredData = CSV_HEADER;

let flag = false;

let currentMode = null;

let pageNumber = 0;

let totalRowsSaved = 0;

let totalRowsSkipped = 0;


/*
 * ============================================================
 * Utility functions
 * ============================================================
 */

/**
 * Update status displayed in the plugin box.
 */
function setStatus(message) {
  const status = document.getElementById('ibkrDownloadStatus');

  if (status) {
    status.innerText = message;
  }

  console.log('[IBKR Data Filter]', message);
}


/**
 * Convert a value into a safe CSV value.
 *
 * Handles:
 *   commas
 *   quotes
 *   line breaks
 *   null
 *   undefined
 */
function csvValue(value) {
  try {
    let text = String(value ?? '');

    if (
      text.includes(',') ||
      text.includes('"') ||
      text.includes('\n') ||
      text.includes('\r')
    ) {
      text = '"' + text.replace(/"/g, '""') + '"';
    }

    return text;

  } catch (error) {
    console.error(
      '[IBKR Data Filter] CSV conversion error:',
      error
    );

    return '';
  }
}


/**
 * Safely read text from a table cell.
 *
 * This function itself does not consider N/A an error.
 * N/A will simply be returned as "N/A".
 */
function getCellText(cell) {
  if (!cell) {
    throw new Error('Cell does not exist');
  }

  return (cell.innerText ?? '').trim();
}


/**
 * Parse YTD for FILTER MODE ONLY.
 *
 * Examples:
 *
 * "12.34%"  -> 12.34
 * "-5.67%"  -> -5.67
 * "N/A"     -> NaN
 * "--"      -> NaN
 * ""        -> NaN
 */
function parseYTD(value) {
  const text = String(value ?? '').trim();

  if (!text) {
    return NaN;
  }

  if (text.toUpperCase() === 'N/A') {
    return NaN;
  }

  const cleaned = text.replace(/[^0-9.-]/g, '');

  if (
    !cleaned ||
    cleaned === '-' ||
    cleaned === '.' ||
    cleaned === '-.'
  ) {
    return NaN;
  }

  const valueNumber = parseFloat(cleaned);

  if (!Number.isFinite(valueNumber)) {
    return NaN;
  }

  return valueNumber;
}


/*
 * ============================================================
 * Row parser
 * ============================================================
 */

/**
 * Parse one IBKR fund row.
 *
 * Current IBKR column mapping from your original extension:
 *
 * cells[0]  = Name
 * cells[3]  = Type
 * cells[8]  = YTD
 * cells[11] = Region
 * cells[14] = ISIN
 * cells[17] = MinimalInv
 *
 * If the table structure is malformed and one of these cells
 * doesn't exist, this function throws an error.
 *
 * The calling loop catches the error and skips ONLY that row.
 */
function parseRow(row) {
  const cells = row.querySelectorAll('td');

  /*
   * Header or completely empty table row.
   */
  if (!cells || cells.length === 0) {
    return null;
  }

  const nameCell = cells[0];
  const typeCell = cells[3];
  const ytdCell = cells[8];
  const regionCell = cells[11];
  const isinCell = cells[14];
  const miniCell = cells[17];

  /*
   * Missing expected structure = malformed row.
   *
   * Throw here so the individual row catch can handle it.
   */
  if (
    !nameCell ||
    !typeCell ||
    !ytdCell ||
    !regionCell ||
    !isinCell ||
    !miniCell
  ) {
    throw new Error(
      `Unexpected column count: ${cells.length}`
    );
  }

  return {
    name: getCellText(nameCell),
    region: getCellText(regionCell),
    type: getCellText(typeCell),
    isin: getCellText(isinCell),
    minimalInv: getCellText(miniCell),
    ytd: getCellText(ytdCell)
  };
}


/*
 * ============================================================
 * Add row to CSV
 * ============================================================
 */

function addRowToCSV(data) {
  filteredData +=
    csvValue(data.name) + ',' +
    csvValue(data.region) + ',' +
    csvValue(data.type) + ',' +
    csvValue(data.isin) + ',' +
    csvValue(data.minimalInv) + ',' +
    csvValue(data.ytd) + '\n';

  totalRowsSaved++;
}


/*
 * ============================================================
 * Process current page - FILTER MODE
 * ============================================================
 */

function processFilterPage(minYTD) {
  const rows =
    document.querySelectorAll('table[role="grid"] tr');

  rows.forEach((row, index) => {
    try {

      const data = parseRow(row);

      /*
       * Header / empty row.
       */
      if (!data) {
        return;
      }

      /*
       * YTD parsing is required ONLY for filtering.
       */
      const ytdNumber = parseYTD(data.ytd);

      /*
       * N/A / invalid YTD:
       *
       * Skip the fund because we cannot determine whether
       * it meets the requested YTD threshold.
       */
      if (!Number.isFinite(ytdNumber)) {
        totalRowsSkipped++;

        console.warn(
          `[IBKR Data Filter] Page ${pageNumber}, ` +
          `row ${index}: invalid YTD. Skipping row.`,
          data
        );

        return;
      }

      /*
       * Apply minimum YTD filter.
       */
      if (ytdNumber >= minYTD) {
        addRowToCSV(data);
      }

    } catch (error) {

      /*
       * MOST IMPORTANT:
       *
       * Any error processing one row affects ONLY this row.
       * The forEach continues processing the remaining rows.
       */
      totalRowsSkipped++;

      console.error(
        `[IBKR Data Filter] Page ${pageNumber}, ` +
        `row ${index}: error parsing row. Skipping.`,
        error,
        row
      );
    }
  });
}


/*
 * ============================================================
 * Process current page - DOWNLOAD ALL MODE
 * ============================================================
 */

function processAllPage() {
  const rows =
    document.querySelectorAll('table[role="grid"] tr');

  rows.forEach((row, index) => {
    try {

      const data = parseRow(row);

      /*
       * Header / empty row.
       */
      if (!data) {
        return;
      }

      /*
       * IMPORTANT:
       *
       * Do NOT parse YTD here.
       *
       * Download All means download the value exactly as IBKR
       * displays it.
       *
       * Examples:
       *
       * 12.5% -> save
       * -8.1% -> save
       * N/A   -> save
       * --    -> save
       * empty -> save
       */

      addRowToCSV(data);

    } catch (error) {

      /*
       * Any unexpected parsing/DOM error skips ONLY this row.
       */
      totalRowsSkipped++;

      console.error(
        `[IBKR Data Filter] Page ${pageNumber}, ` +
        `row ${index}: error parsing row. Skipping.`,
        error,
        row
      );
    }
  });
}


/*
 * ============================================================
 * Pagination
 * ============================================================
 */

function goToNextPage(callback) {

  if (!flag) {
    setStatus(
      `Stopped. ${totalRowsSaved} rows collected.`
    );

    return;
  }

  const nextPageButton =
    document.querySelector(
      'button[aria-label="Next Page"]'
    );

  /*
   * No Next Page button.
   *
   * Don't crash.
   */
  if (!nextPageButton) {
    console.error(
      '[IBKR Data Filter] Next Page button not found.'
    );

    setStatus(
      `Next Page button not found. ` +
      `${totalRowsSaved} rows collected.`
    );

    return;
  }

  /*
   * Last page reached.
   */
  if (
    nextPageButton.disabled ||
    nextPageButton.getAttribute('disabled') !== null
  ) {
    flag = false;

    setStatus(
      `Complete. ${totalRowsSaved} rows saved, ` +
      `${totalRowsSkipped} skipped.`
    );

    saveFile();

    return;
  }

  /*
   * Move to next page.
   */
  nextPageButton.click();

  setStatus(
    `Loading next page... ` +
    `${totalRowsSaved} rows collected.`
  );

  /*
   * Give IBKR time to update the grid.
   *
   * This preserves the general timing approach used by
   * your original extension.
   */
  setTimeout(() => {

    if (!flag) {
      setStatus(
        `Stopped. ${totalRowsSaved} rows collected.`
      );

      return;
    }

    callback();

  }, 10000);
}


/*
 * ============================================================
 * FILTER crawler
 * ============================================================
 */

function filterAndSave(minYTD) {

  if (!flag) {
    return;
  }

  pageNumber++;

  setStatus(
    `Filtering page ${pageNumber}...`
  );

  try {

    processFilterPage(minYTD);

  } catch (error) {

    /*
     * Page-level protection.
     *
     * Normally row errors are already caught individually.
     * This protects against an unexpected problem outside
     * individual row parsing.
     */
    console.error(
      `[IBKR Data Filter] Error processing page ${pageNumber}:`,
      error
    );
  }

  goToNextPage(
    () => filterAndSave(minYTD)
  );
}


/*
 * ============================================================
 * DOWNLOAD ALL crawler
 * ============================================================
 */

function downloadAll() {

  if (!flag) {
    return;
  }

  pageNumber++;

  setStatus(
    `Downloading page ${pageNumber}...`
  );

  try {

    processAllPage();

  } catch (error) {

    console.error(
      `[IBKR Data Filter] Error processing page ${pageNumber}:`,
      error
    );
  }

  goToNextPage(downloadAll);
}


/*
 * ============================================================
 * Save CSV
 * ============================================================
 */

function saveFile() {
  try {

    const blob = new Blob(
      [filteredData],
      {
        type: 'text/csv;charset=utf-8;'
      }
    );

    const url = URL.createObjectURL(blob);

    const a = document.createElement('a');

    a.href = url;
    a.download = 'Data.csv';

    document.body.appendChild(a);

    a.click();

    document.body.removeChild(a);

    /*
     * Release browser memory.
     */
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 1000);

  } catch (error) {

    console.error(
      '[IBKR Data Filter] Error saving CSV:',
      error
    );

    setStatus('Error saving CSV. Check console.');
  }
}


/*
 * ============================================================
 * Reset crawler
 * ============================================================
 */

function resetCrawler(mode) {

  filteredData = CSV_HEADER;

  flag = true;

  currentMode = mode;

  pageNumber = 0;

  totalRowsSaved = 0;

  totalRowsSkipped = 0;
}


/*
 * ============================================================
 * Filter button
 * ============================================================
 */

document
  .getElementById('filterButton')
  .addEventListener('click', () => {

    const input =
      document.getElementById('minYTD');

    const minYTD =
      parseFloat(input.value);

    if (!Number.isFinite(minYTD)) {

      setStatus(
        'Please enter a valid minimum YTD.'
      );

      return;
    }

    resetCrawler('filter');

    setStatus(
      `Starting filter: YTD >= ${minYTD}`
    );

    filterAndSave(minYTD);
  });


/*
 * ============================================================
 * Download All button
 * ============================================================
 */

document
  .getElementById('downloadAllButton')
  .addEventListener('click', () => {

    resetCrawler('all');

    setStatus(
      'Starting full download...'
    );

    downloadAll();
  });


/*
 * ============================================================
 * Stop button
 * ============================================================
 */

document
  .getElementById('stopButton')
  .addEventListener('click', () => {

    flag = false;

    setStatus(
      `Stopped. ${totalRowsSaved} rows collected. ` +
      `Click Save to download current data.`
    );
  });


/*
 * ============================================================
 * Save button
 * ============================================================
 */

document
  .getElementById('saveButton')
  .addEventListener('click', () => {

    saveFile();

    setStatus(
      `Saved ${totalRowsSaved} current rows.`
    );
  });