<script lang="ts">
  import { GoogleGenAI } from "@google/genai";

  // --- State (Svelte 5 Runes) ---
  let dragOver = $state(false);
  let preview = $state<string | null>(null);
  let fileName = $state<string | null>(null);
  let fileObj = $state<File | null>(null);
  let error = $state<string | null>(null);
  let loading = $state(false);
  let instrument = $state<'guitar' | 'bass'>('guitar');

  // Modal & PDF Download states
  let showModal = $state(false);
  let modalLoading = $state(false);

  // Chord sheet result & Transposition states
  let result = $state<ChordSheet | null>(null);
  let targetKey = $state<string>('');
  let capo = $state<number>(0);
  
  // Custom Dropdown State
  let keyDropdownOpen = $state(false);

  let inputEl: HTMLInputElement;

  // --- Types ---
  interface ChordEntry { position: number; chord: string }
  interface SheetLine  { text: string; chords: ChordEntry[] }
  interface ChordSheet { title: string; artist: string; key: string; lines: SheetLine[] }

  // --- Muzikale Transpositie Logica ---
  const CHROMATIC_SCALE = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const FLAT_MAP: Record<string, string> = { 'Db': 'C#', 'Eb': 'D#', 'Gb': 'F#', 'Ab': 'G#', 'Bb': 'A#' };

  function getRootAndExtension(keyStr: string) {
    if (!keyStr) return { root: 'C', ext: '' };
    const match = keyStr.match(/^([A-G][#b]?)(.*)$/);
    if (!match) return { root: 'C', ext: '' };
    let root = match[1];
    if (FLAT_MAP[root]) root = FLAT_MAP[root];
    return { root, ext: match[2] };
  }

  function getSemitoneShift(): number {
    if (!result || !result.key) return -capo;
    const orig = getRootAndExtension(result.key);
    const target = getRootAndExtension(targetKey);
    
    const origIdx = CHROMATIC_SCALE.indexOf(orig.root);
    const targetIdx = CHROMATIC_SCALE.indexOf(target.root);
    
    if (origIdx === -1 || targetIdx === -1) return -capo;
    
    return (targetIdx - origIdx) - capo;
  }

  function transposeChord(chord: string, shift: number): string {
    if (shift === 0 || !chord) return chord;
    
    if (chord.includes('/')) {
      return chord.split('/').map(c => transposeChord(c, shift)).join('/');
    }
    
    const match = chord.match(/^([A-G][#b]?)(.*)$/);
    if (!match) return chord;
    
    let root = match[1];
    const ext = match[2];
    
    if (FLAT_MAP[root]) root = FLAT_MAP[root];
    const idx = CHROMATIC_SCALE.indexOf(root);
    if (idx === -1) return chord;
    
    const newIdx = (idx + shift + 120) % 12;
    return CHROMATIC_SCALE[newIdx] + ext;
  }

  // --- Upload logica ---
  const ACCEPTED = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
  const MAX_MB = 10;

  function validate(file: File): string | null {
    if (!ACCEPTED.includes(file.type)) return 'Alleen JPG, PNG, WEBP of PDF toegestaan';
    if (file.size > MAX_MB * 1024 * 1024) return `Bestand mag maximaal ${MAX_MB} MB zijn`;
    return null;
  }

  function processFile(file: File) {
    error = null;
    result = null;
    const msg = validate(file);
    if (msg) { error = msg; return; }

    fileName = file.name;
    fileObj  = file;

    if (file.type !== 'application/pdf') {
      const reader = new FileReader();
      reader.onload = (e) => { preview = e.target?.result as string; };
      reader.readAsDataURL(file);
    } else {
      preview = null;
    }
  }

  function onDrop(e: DragEvent) {
    dragOver = false;
    const file = e.dataTransfer?.files[0];
    if (file) processFile(file);
  }

  function onInput(e: Event) {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (file) processFile(file);
  }

  function reset() {
    preview  = null;
    fileName = null;
    fileObj  = null;
    error    = null;
    result   = null;
    targetKey = '';
    capo     = 0;
    keyDropdownOpen = false;
    if (inputEl) inputEl.value = '';
  }

  // --- Gemini API Call ---
  async function convert() {
    if (!fileObj) return;
    loading = true;
    error   = null;

    try {
      const base64 = await toBase64(fileObj);
      const mimeType = fileObj.type === 'application/pdf' ? 'application/pdf' : fileObj.type;

      const ai = new GoogleGenAI({ apiKey: import.meta.env.VITE_GEMINI_API_KEY });

      const promptText = `Analyseer deze bladmuziek voor ${instrument === 'guitar' ? 'gitaar' : 'bas'}.
Geef de songtekst terug met de bijbehorende akkoorden en achterhaal de hoofd-toonsoort (key) van het nummer.
Reageer ALLEEN met geldige JSON in dit exacte formaat, geen uitleg of markdown:
{
  "title": "naam van het nummer",
  "artist": "naam van de artiest",
  "key": "oorspronkelijke toonsoort van het nummer, bijv. C of Am of F#m",
  "lines": [
    {
      "text": "de songtekstregel",
      "chords": [
        { "position": 0, "chord": "Am" }
      ]
    }
  ]
}
- "position" is de exacte karakterpositie in "text" waarop het akkoord begint.
- Lege regels (tussenruimtes tussen coupletten) mogen een lege "text" hebben met een lege "chords" array.`;

      const response = await ai.models.generateContent({
        model: "gemini-3.5-flash",
        contents: [
          {
            inlineData: {
              mimeType: mimeType,
              data: base64
            }
          },
          promptText
        ]
      });

      const raw = response.text || '';
      const clean = raw.replace(/```json|```/g, '').trim();
      
      const parsed = JSON.parse(clean) as ChordSheet;
      result = parsed;
      targetKey = parsed.key || 'C';
      capo = 0;

    } catch (e: unknown) {
      console.error(e);
      error = e instanceof Error ? e.message : 'Er ging iets mis bij de omzetting';
    } finally {
      loading = false;
    }
  }

  function toBase64(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload  = () => resolve((r.result as string).split(',')[1]);
      r.onerror = () => reject(new Error('Bestand lezen mislukt'));
      r.readAsDataURL(file);
    });
  }

  function buildChordLine(line: SheetLine): string {
    if (!line.chords.length) return '';
    
    const shift = getSemitoneShift();
    const processedChords = line.chords.map(c => ({
      position: c.position,
      chord: transposeChord(c.chord, shift)
    }));
    
    const maxChordPos = Math.max(...processedChords.map(c => c.position + c.chord.length));
    const allocatedLength = Math.max(line.text.length, maxChordPos) + 2;
    
    const arr = Array(allocatedLength).fill(' ');
    for (const { position, chord } of processedChords) {
      for (let i = 0; i < chord.length; i++) {
        arr[position + i] = chord[i];
      }
    }
    return arr.join('').trimEnd();
  }

  // --- High-Res PDF Exporter ---
  async function downloadPDF() {
    if (!result) return;
    modalLoading = true;

    try {
      if (!(window as any).html2pdf) {
        await new Promise((resolve, reject) => {
          const script = document.createElement('script');
          script.src = 'https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js';
          script.onload = resolve;
          script.onerror = reject;
          document.head.appendChild(script);
        });
      }

      const element = document.getElementById('chord-sheet-page');
      if (!element) return;

      const sanitizeName = (str: string) => str.replace(/[\/\\?%*:|"<>\s]+/g, '_');
      const options = {
        margin:       [15, 12, 15, 12], 
        filename:     `${sanitizeName(result.artist)}_-_${sanitizeName(result.title)}.pdf`,
        image:        { type: 'jpeg', quality: 0.98 },
        html2canvas:  { scale: 2.5, useCORS: true, logging: false, scrollX: 0, scrollY: 0 },
        jsPDF:        { unit: 'mm', format: 'a4', orientation: 'portrait' }
      };

      await (window as any).html2pdf().from(element).set(options).save();
      showModal = false;
    } catch (err) {
      console.error(err);
      error = 'Exporteren van PDF mislukt.';
    } finally {
      modalLoading = false;
    }
  }
</script>

<div class="min-h-screen bg-linear-to-br from-slate-950 via-indigo-950 to-purple-950 text-slate-100 flex flex-col font-sans antialiased selection:bg-indigo-500/30">

  <header class="bg-white/5 backdrop-blur-md border-b border-white/10 px-6 py-4 flex items-center justify-between shadow-lg">
    <div class="flex items-center gap-3">
      <div class="w-8 h-8 bg-linear-to-tr from-indigo-500 to-purple-500 rounded-lg flex items-center justify-center text-white shadow-md shadow-indigo-500/20">
        <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
          <path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>
        </svg>
      </div>
      <span class="font-bold text-white text-lg tracking-tight">ChordConvert</span>
    </div>
  </header>

  <main class="flex-1 max-w-4xl mx-auto w-full px-4 py-10 flex flex-col gap-8">

    <div class="text-center flex flex-col gap-2">
      <h1 class="text-4xl font-black tracking-tight text-transparent bg-clip-text bg-linear-to-r from-white via-indigo-200 to-purple-200">Bladmuziek converter</h1>
      <p class="text-indigo-200/60 text-sm max-w-md mx-auto">Zet afbeeldingen en PDF's binnen enkele seconden om in strak uitgelijnde akkoordenschema's.</p>
    </div>

    <div class="bg-white/5 backdrop-blur-xl border border-white/10 rounded-2xl p-6 flex flex-col gap-6 shadow-2xl">
      
      <div class="flex items-center justify-between border-b border-white/5 pb-4">
        <span class="text-xs font-bold uppercase tracking-widest text-indigo-300">Instrument</span>
        <div class="flex bg-black/20 p-1 rounded-lg text-xs font-semibold border border-white/5">
          <button
            class="px-4 py-1.5 rounded-md transition-all {instrument === 'guitar' ? 'bg-linear-to-r from-indigo-500 to-purple-500 text-white shadow-md' : 'text-slate-400 hover:text-slate-200'}"
            onclick={() => instrument = 'guitar'}
          >Gitaar</button>
          <button
            class="px-4 py-1.5 rounded-md transition-all {instrument === 'bass' ? 'bg-linear-to-r from-indigo-500 to-purple-500 text-white shadow-md' : 'text-slate-400 hover:text-slate-200'}"
            onclick={() => instrument = 'bass'}
          >Bas</button>
        </div>
      </div>

      {#if !fileName}
        <button
          class="flex flex-col items-center justify-center gap-4 w-full min-h-[160px] border-2 border-dashed rounded-xl transition-all cursor-pointer group
            {dragOver ? 'border-indigo-400 bg-white/5' : 'border-white/10 bg-black/10 hover:border-white/20 hover:bg-white/5'}"
          ondragover={(e) => { e.preventDefault(); dragOver = true; }}
          ondragleave={() => dragOver = false}
          ondrop={(e) => { e.preventDefault(); onDrop(e); }}
          onclick={() => inputEl.click()}
        >
          <div class="w-12 h-12 rounded-xl bg-white/5 border border-white/10 flex items-center justify-center text-indigo-300 shadow-inner group-hover:scale-105 transition-transform">
            <svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>
            </svg>
          </div>
          <div class="text-center">
            <p class="text-sm font-medium text-slate-200">Sleep je bestand hierheen of klik om te bladeren</p>
            <p class="text-xs text-slate-500 mt-1">Afbeelding of PDF · Max 10 MB</p>
          </div>
        </button>
      {:else}
        <div class="flex items-center gap-4 p-4 rounded-xl border border-white/10 bg-black/20">
          {#if preview}
            <img src={preview} alt="Preview" class="w-12 h-12 object-cover rounded-lg border border-white/10 bg-slate-800" />
          {:else}
            <div class="w-12 h-12 rounded-lg bg-indigo-950 flex items-center justify-center text-indigo-200 shrink-0 font-mono text-xs font-bold border border-indigo-400/20">
              PDF
            </div>
          {/if}
          <div class="flex-1 min-w-0">
            <p class="text-sm font-medium text-slate-200 truncate">{fileName}</p>
            <p class="text-xs text-slate-500 mt-0.5">{fileObj ? (fileObj.size / 1024).toFixed(0) + ' KB' : ''}</p>
          </div>
          <button class="text-xs text-slate-400 hover:text-red-400 font-medium transition-colors px-2 py-1" onclick={reset}>
            Verwijderen
          </button>
        </div>
      {/if}

      <input bind:this={inputEl} type="file" accept=".jpg,.jpeg,.png,.webp,.pdf" class="sr-only" onchange={onInput} />

      {#if error}
        <div class="flex items-center gap-3 text-sm text-red-200 bg-red-950/40 border border-red-500/20 rounded-lg px-4 py-3">
          <svg class="w-4 h-4 shrink-0 text-red-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>
          </svg>
          {error}
        </div>
      {/if}

      <button
        class="w-full py-3.5 rounded-lg font-semibold text-sm transition-all flex items-center justify-center gap-2 tracking-wide
          {fileName && !loading ? 'bg-linear-to-r from-indigo-500 via-purple-500 to-pink-500 hover:opacity-95 text-white shadow-lg shadow-indigo-500/20 active:scale-[0.995]' : 'bg-white/5 text-slate-500 cursor-not-allowed'}"
        onclick={convert}
        disabled={!fileName || loading}
      >
        {#if loading}
          <svg class="animate-spin w-4 h-4 text-white/70" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
            <circle cx="12" cy="12" r="10" class="opacity-25"/><path d="M12 2a10 10 0 0 1 10 10" class="opacity-75"/>
          </svg>
          Bladmuziek analyseren...
        {:else}
          Genereer akkoordenschema
        {/if}
      </button>
    </div>

    {#if result}
      <div class="bg-white/5 backdrop-blur-xl border border-white/10 rounded-2xl p-6 flex flex-col sm:flex-row gap-6 shadow-2xl items-start sm:items-center justify-between animate-in fade-in slide-in-from-bottom-4 duration-300">
        
        <div class="flex flex-col gap-1.5 w-full sm:w-auto relative">
          <span class="text-xs font-bold uppercase tracking-widest text-indigo-300">Toonsoort</span>
          <div class="relative mt-1 w-full sm:w-48">
            <button 
              type="button"
              onclick={() => keyDropdownOpen = !keyDropdownOpen}
              class="w-full bg-black/40 border border-white/10 rounded-lg px-3 py-2 text-sm text-slate-200 focus:outline-hidden focus:border-indigo-500 flex items-center justify-between cursor-pointer shadow-inner"
            >
              <span class="font-medium">
                {targetKey} {result.key === targetKey ? '(Origineel)' : ''}
              </span>
              <svg 
                class="w-4 h-4 text-slate-400 transition-transform duration-200 {keyDropdownOpen ? 'rotate-180' : ''}" 
                fill="none" stroke="currentColor" viewBox="0 0 24 24"
              >
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"/>
              </svg>
            </button>

            {#if keyDropdownOpen}
              <div class="absolute left-0 right-0 z-50 mt-1 max-h-60 overflow-y-auto bg-slate-900/95 backdrop-blur-md border border-white/10 rounded-lg shadow-2xl divide-y divide-white/5 animate-in fade-in slide-in-from-top-1 duration-100">
                {#each CHROMATIC_SCALE as note}
                  {@const ext = getRootAndExtension(result.key).ext}
                  {@const optionValue = note + ext}
                  <button
                    type="button"
                    class="w-full text-left px-3 py-2 text-sm hover:bg-white/10 transition-colors flex items-center justify-between
                      {targetKey === optionValue ? 'text-indigo-400 font-bold bg-white/5' : 'text-slate-300'}"
                    onclick={() => {
                      targetKey = optionValue;
                      keyDropdownOpen = false;
                    }}
                  >
                    <span>{note}{ext}</span>
                    {#if result.key === optionValue}
                      <span class="text-[10px] text-slate-500 uppercase tracking-wider font-semibold">Origineel</span>
                    {/if}
                  </button>
                {/each}
              </div>

              <button 
                type="button" 
                title="button"
                tabindex="-1"
                class="fixed inset-0 z-40 cursor-default" 
                onclick={() => keyDropdownOpen = false}
              ></button>
            {/if}
          </div>
        </div>

        <div class="flex flex-col gap-1.5 w-full sm:w-auto flex-1 max-w-xs">
          <div class="flex justify-between items-center">
            <span class="text-xs font-bold uppercase tracking-widest text-purple-300">Capo Positie</span>
            <span class="text-xs font-mono font-bold px-2 py-0.5 bg-purple-500/20 text-purple-300 rounded border border-purple-500/30">
              {capo === 0 ? 'Geen' : 'Fret ' + capo}
            </span>
          </div>
          <div class="flex items-center gap-4 mt-2">
            <input 
              type="range" 
              min="0" 
              max="11" 
              bind:value={capo} 
              class="w-full accent-purple-500 h-2 bg-black/40 rounded-lg appearance-none cursor-pointer"
            />
          </div>
        </div>
      </div>

      <div class="flex flex-col gap-4 animate-in fade-in duration-300">
        <div class="flex justify-end">
          <button
            class="flex items-center gap-2 text-sm bg-white/10 hover:bg-white/15 border border-white/10 text-white font-medium px-4 py-2 rounded-lg transition-all shadow-md backdrop-blur-md active:scale-[0.98]"
            onclick={() => showModal = true}
          >
            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>
            </svg>
            Opslaan als PDF
          </button>
        </div>

        <div class="bg-white border border-slate-200 shadow-2xl p-8 mx-auto w-full max-w-[210mm] min-h-[297mm] flex flex-col gap-6 select-text rounded-md">
          
          <div id="chord-sheet-page" class="bg-white text-slate-950 w-full flex flex-col gap-6">
            <div class="border-b border-slate-200 pb-4">
              <h2 class="text-2xl font-bold tracking-tight text-slate-900 font-sans mb-1">{result.title}</h2>
              <p class="text-base font-medium text-slate-500 font-sans mb-3">{result.artist}</p>
              
              <div class="flex items-center gap-3 text-xs font-mono text-slate-400 uppercase tracking-wider">
                <span>{instrument === 'guitar' ? 'Gitaar' : 'Bas'}</span>
                <span class="w-1 h-1 bg-slate-300 rounded-full"></span>
                <span>Standard Tuning</span>
                <span class="w-1 h-1 bg-slate-300 rounded-full"></span>
                <span class="text-indigo-600 font-bold">Key: {targetKey}</span>
                {#if capo > 0}
                  <span class="w-1 h-1 bg-slate-300 rounded-full"></span>
                  <span class="text-purple-600 font-bold">Capo: {capo}</span>
                {/if}
              </div>
            </div>

            <div class="font-mono text-xs sm:text-sm tracking-normal text-slate-900 p-0.5">
              {#each result.lines as line}
                {#if line.text.trim() === '' && line.chords.length === 0}
                  <div class="h-3"></div>
                {:else}
                  {@const chordLine = buildChordLine(line)}
                  <div class="mb-2.5 whitespace-pre flex flex-col">
                    {#if chordLine.trim()}
                      <div class="text-indigo-600 font-bold leading-none mb-0.5 select-none">{chordLine}</div>
                    {/if}
                    <div class="text-slate-800 font-medium leading-none">{line.text || ' '}</div>
                  </div>
                {/if}
              {/each}
            </div>
          </div>

        </div>
      </div>
    {/if}
  </main>

  {#if showModal}
    <div class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-md animate-in fade-in duration-150" role="dialog" aria-modal="true">
      <div class="bg-slate-900/80 backdrop-blur-2xl border border-white/10 rounded-xl max-w-sm w-full p-6 shadow-2xl flex flex-col gap-4 animate-in zoom-in-95 duration-150 text-white">
        
        <div class="flex items-center gap-3 border-b border-white/5 pb-3">
          <div class="w-9 h-9 bg-white/5 border border-white/10 text-indigo-300 rounded-lg flex items-center justify-center shrink-0">
            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>
            </svg>
          </div>
          <div>
            <h3 class="text-sm font-bold text-white">PDF downloaden</h3>
            <p class="text-xs text-slate-400">Het schema wordt opgeslagen als A4-document.</p>
          </div>
        </div>

        <div class="bg-black/20 rounded-lg p-3 border border-white/5 flex flex-col gap-2 text-xs">
          <div class="flex justify-between gap-4">
            <span class="text-slate-500">Nummer:</span> 
            <span class="font-semibold text-slate-200 truncate text-right">{result?.title}</span>
          </div>
          <div class="flex justify-between gap-4">
            <span class="text-slate-500">Artiest:</span> 
            <span class="font-semibold text-slate-200 truncate text-right">{result?.artist}</span>
          </div>
          <div class="flex justify-between gap-4">
            <span class="text-slate-500">Gekozen Key:</span> 
            <span class="font-semibold text-indigo-300 truncate text-right">{targetKey}</span>
          </div>
          {#if capo > 0}
            <div class="flex justify-between gap-4">
              <span class="text-slate-500">Capo:</span> 
              <span class="font-semibold text-purple-300 truncate text-right">Fret {capo}</span>
            </div>
          {/if}
        </div>

        <div class="flex items-center gap-3 mt-1">
          <button
            class="flex-1 py-2 rounded-lg border border-white/10 text-xs font-semibold text-slate-300 hover:bg-white/5 transition-colors"
            onclick={() => showModal = false}
            disabled={modalLoading}
          >
            Annuleren
          </button>
          <button
            class="flex-1 py-2 bg-linear-to-r from-indigo-500 to-purple-500 text-white rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-2 shadow-md shadow-indigo-500/10"
            onclick={downloadPDF}
            disabled={modalLoading}
          >
            {#if modalLoading}
              <svg class="animate-spin w-3.5 h-3.5 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
                <circle cx="12" cy="12" r="10" class="opacity-25"/><path d="M12 2a10 10 0 0 1 10 10" class="opacity-75"/>
              </svg>
              Verwerken...
            {:else}
              Bevestigen
            {/if}
          </button>
        </div>

      </div>
    </div>
  {/if}

  <footer class="text-center py-8 text-xs text-slate-600 mt-auto">
    ChordConvert · Powered by Gemini 3.5 Flash 
  </footer>
</div>