"use strict";

const PAGE_WIDTH = 2480;
const PAGE_HEIGHT = 3508;
const CELL_WIDTH = PAGE_WIDTH / 2;
const CELL_HEIGHT = PAGE_HEIGHT / 4;
const SLOT_COUNT = 8;
const MAX_ZOOM = 4;
const PROJECT_MAGIC = "FOTOALBUM\n";
const encoder = new TextEncoder();
const slots = Array(SLOT_COUNT).fill(null);

const sheet = document.querySelector("#sheet");
const count = document.querySelector("#photo-count");
const progress = document.querySelector("progress");
const photoInput = document.querySelector("#photo-input");
const projectInput = document.querySelector("#project-input");
const openButton = document.querySelector("#open-project");
const saveButton = document.querySelector("#save-project");
const exportButton = document.querySelector("#export");
const notice = document.querySelector("#notice");
const cropDialog = document.querySelector("#crop-dialog");
const cropPreview = document.querySelector("#crop-preview");
const cropImage = cropPreview.querySelector("img");
const zoom = document.querySelector("#zoom");
const zoomValue = document.querySelector("#zoom-value");
const rotation = document.querySelector("#rotation");
const rotationValue = document.querySelector("#rotation-value");
const exportDialog = document.querySelector("#export-dialog");
const exportStatus = document.querySelector("#export-status");

let selectedSlot = null;
let cropDraft = null;
let drag = null;
let busy = false;
let exporting = false;
let noticeTimer;

const centeredCrop = () => ({ zoom: 1, x: 0, y: 0, angle: 0 });
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const icon = (name) => `<svg aria-hidden="true"><use href="#${name}"/></svg>`;

function cropGeometry(image, crop, width, height) {
  const radians = crop.angle * Math.PI / 180;
  const cosine = Math.cos(radians);
  const sine = Math.sin(radians);
  // Measure the frame in the rotated photo's own axes to keep every corner covered.
  const frameWidth = width * Math.abs(cosine) + height * Math.abs(sine);
  const frameHeight = width * Math.abs(sine) + height * Math.abs(cosine);
  const scale = Math.max(frameWidth / image.naturalWidth, frameHeight / image.naturalHeight) * crop.zoom;
  const imageWidth = image.naturalWidth * scale;
  const imageHeight = image.naturalHeight * scale;
  const travelX = Math.max(0, (imageWidth - frameWidth) / 2);
  const travelY = Math.max(0, (imageHeight - frameHeight) / 2);
  const offsetX = crop.x * travelX;
  const offsetY = crop.y * travelY;
  return {
    width: imageWidth, height: imageHeight, travelX, travelY, radians, sine, cosine,
    centerX: width / 2 + offsetX * cosine - offsetY * sine,
    centerY: height / 2 + offsetX * sine + offsetY * cosine
  };
}

function positionImage(element, image, crop) {
  const area = cropGeometry(image, crop, CELL_WIDTH, CELL_HEIGHT);
  element.style.width = `${area.width / CELL_WIDTH * 100}%`;
  element.style.height = `${area.height / CELL_HEIGHT * 100}%`;
  element.style.left = `${(area.centerX - area.width / 2) / CELL_WIDTH * 100}%`;
  element.style.top = `${(area.centerY - area.height / 2) / CELL_HEIGHT * 100}%`;
  element.style.transform = `rotate(${crop.angle}deg)`;
}

function showNotice(message) {
  clearTimeout(noticeTimer);
  notice.textContent = message;
  notice.hidden = false;
  noticeTimer = setTimeout(() => { notice.hidden = true; }, 4800);
}

function syncControls() {
  const filled = slots.filter(Boolean).length;
  count.textContent = `${filled} из ${SLOT_COUNT}`;
  progress.value = filled;
  saveButton.disabled = busy || !filled;
  exportButton.disabled = busy || !filled;
  openButton.disabled = busy;
}

function renderSlot(index) {
  const button = sheet.children[index].firstElementChild;
  const photo = slots[index];
  button.replaceChildren();
  if (!photo) {
    button.setAttribute("aria-label", `Добавить фото в ячейку ${index + 1}`);
    button.innerHTML = `<span class="placeholder"><span class="plus-icon">${icon("plus")}</span>Добавить фото</span>`;
    return;
  }
  button.setAttribute("aria-label", `Редактировать фото в ячейке ${index + 1}`);
  const image = photo.image.cloneNode();
  image.alt = "";
  image.draggable = false;
  positionImage(image, photo.image, photo.crop);
  const label = document.createElement("span");
  label.className = "edit-label";
  label.innerHTML = `${icon("edit")} Edit`;
  button.append(image, label);
}

function pickPhoto(index) {
  if (busy) return;
  selectedSlot = index;
  photoInput.click();
}

for (let index = 0; index < SLOT_COUNT; index++) {
  const cell = document.createElement("div");
  cell.className = "cell";
  const button = document.createElement("button");
  button.type = "button";
  button.className = "cell-photo";
  button.addEventListener("click", () => {
    if (busy) return;
    if (slots[index]) openCrop(index);
    else pickPhoto(index);
  });
  cell.addEventListener("dragover", (event) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = busy ? "none" : "copy";
    if (!busy) cell.classList.add("dragover");
  });
  cell.addEventListener("dragleave", (event) => {
    if (!cell.contains(event.relatedTarget)) cell.classList.remove("dragover");
  });
  cell.addEventListener("drop", (event) => {
    event.preventDefault();
    cell.classList.remove("dragover");
    const file = event.dataTransfer.files[0];
    if (file) void addPhoto(index, file);
  });
  cell.append(button);
  sheet.append(cell);
  renderSlot(index);
}

window.addEventListener("dragover", (event) => {
  if (event.dataTransfer.types.includes("Files")) event.preventDefault();
});
window.addEventListener("drop", (event) => {
  if (event.dataTransfer.types.includes("Files")) event.preventDefault();
});

async function loadPhoto(file, crop = centeredCrop()) {
  const url = URL.createObjectURL(file);
  const image = new Image();
  image.src = url;
  try {
    await image.decode();
    if (!image.naturalWidth || !image.naturalHeight) throw new Error("Empty image");
    return { file, url, image, crop: { ...centeredCrop(), ...crop } };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

function updateSlot(index, photo) {
  if (slots[index]) URL.revokeObjectURL(slots[index].url);
  slots[index] = photo;
  renderSlot(index);
}

async function doFileOperation(operation, errorMessage) {
  if (busy) return;
  busy = true;
  syncControls();
  try {
    await operation();
  } catch (error) {
    showNotice(errorMessage);
  } finally {
    busy = false;
    syncControls();
  }
}

function addPhoto(index, file) {
  return doFileOperation(async () => {
    const photo = await loadPhoto(file);
    updateSlot(index, photo);
    if (cropDialog.open && selectedSlot === index) {
      cropDraft = { ...photo.crop };
      cropImage.src = photo.url;
      renderCrop();
    }
  }, "Не удалось открыть фото. Попробуйте JPEG, PNG или WebP.");
}

photoInput.addEventListener("change", () => {
  const file = photoInput.files[0];
  photoInput.value = "";
  if (file && selectedSlot !== null) void addPhoto(selectedSlot, file);
});

function renderCrop() {
  positionImage(cropImage, slots[selectedSlot].image, cropDraft);
  zoom.value = cropDraft.zoom;
  zoomValue.value = `${Math.round(cropDraft.zoom * 100)}%`;
  rotation.value = cropDraft.angle;
  rotationValue.value = `${cropDraft.angle.toLocaleString("ru-RU")}°`;
  rotation.setAttribute("aria-valuetext", rotationValue.value);
}

function openCrop(index) {
  drag = null;
  selectedSlot = index;
  const photo = slots[index];
  cropDraft = { ...photo.crop };
  cropImage.src = photo.url;
  renderCrop();
  cropDialog.showModal();
}

cropDialog.addEventListener("close", () => {
  if (cropDialog.open) return;
  drag = null;
  cropDraft = null;
  cropImage.removeAttribute("src");
});

zoom.addEventListener("input", () => {
  cropDraft.zoom = Number(zoom.value);
  renderCrop();
});
rotation.addEventListener("input", () => {
  cropDraft.angle = Number(rotation.value);
  renderCrop();
});
document.querySelector("#reset-crop").addEventListener("click", () => {
  cropDraft = centeredCrop();
  renderCrop();
});
document.querySelector("#apply-crop").addEventListener("click", () => {
  if (busy) return;
  slots[selectedSlot].crop = cropDraft;
  renderSlot(selectedSlot);
  cropDialog.close();
});
document.querySelector("#remove-photo").addEventListener("click", () => {
  if (busy) return;
  updateSlot(selectedSlot, null);
  syncControls();
  cropDialog.close();
});
document.querySelector("#replace-photo").addEventListener("click", () => pickPhoto(selectedSlot));

function moveCrop(from, dx, dy) {
  const { width, height } = cropPreview.getBoundingClientRect();
  const { travelX, travelY, cosine, sine } = cropGeometry(slots[selectedSlot].image, cropDraft, width, height);
  if (travelX > 0) cropDraft.x = clamp(from.x + (dx * cosine + dy * sine) / travelX, -1, 1);
  if (travelY > 0) cropDraft.y = clamp(from.y + (dy * cosine - dx * sine) / travelY, -1, 1);
  renderCrop();
}

cropPreview.addEventListener("pointerdown", (event) => {
  if (drag || event.button !== 0 || busy) return;
  cropPreview.setPointerCapture(event.pointerId);
  drag = { id: event.pointerId, startX: event.clientX, startY: event.clientY, crop: { ...cropDraft } };
});
cropPreview.addEventListener("pointermove", (event) => {
  if (drag?.id === event.pointerId) {
    moveCrop(drag.crop, event.clientX - drag.startX, event.clientY - drag.startY);
  }
});
cropPreview.addEventListener("lostpointercapture", (event) => {
  if (drag?.id === event.pointerId) drag = null;
});
cropPreview.addEventListener("keydown", (event) => {
  const steps = { ArrowLeft: [-8, 0], ArrowRight: [8, 0], ArrowUp: [0, -8], ArrowDown: [0, 8] };
  if (!Object.hasOwn(steps, event.key)) return;
  event.preventDefault();
  moveCrop(cropDraft, ...steps[event.key]);
});

document.querySelectorAll("[data-close]").forEach((button) => {
  button.addEventListener("click", () => button.closest("dialog").close());
});

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function saveProject() {
  const entries = slots.map((photo) => photo && {
    name: photo.file.name, type: photo.file.type, size: photo.file.size, crop: photo.crop
  });
  const manifest = encoder.encode(JSON.stringify({ version: 1, entries }));
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, manifest.length);
  const originals = slots.filter(Boolean).map(({ file }) => file);
  download(new Blob([PROJECT_MAGIC, length, manifest, ...originals]), "Фотоальбом.fotoalbum");
}

function validateEntry(entry) {
  if (entry === null) return;
  if (!entry || typeof entry.name !== "string" || typeof entry.type !== "string" ||
      !Number.isSafeInteger(entry.size) || entry.size <= 0 ||
      !Number.isFinite(entry.crop?.zoom) || entry.crop.zoom < 1 || entry.crop.zoom > MAX_ZOOM ||
      !Number.isFinite(entry.crop.x) || Math.abs(entry.crop.x) > 1 ||
      !Number.isFinite(entry.crop.y) || Math.abs(entry.crop.y) > 1 ||
      (entry.crop.angle !== undefined && (!Number.isFinite(entry.crop.angle) || Math.abs(entry.crop.angle) > 180))) {
    throw new Error("Invalid project entry");
  }
}

async function readProject(file) {
  const headerSize = PROJECT_MAGIC.length + 4;
  const header = await file.slice(0, headerSize).arrayBuffer();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  if (header.byteLength !== headerSize ||
      decoder.decode(header.slice(0, PROJECT_MAGIC.length)) !== PROJECT_MAGIC) {
    throw new Error("Invalid project signature");
  }
  const manifestLength = new DataView(header).getUint32(PROJECT_MAGIC.length);
  let offset = headerSize + manifestLength;
  if (manifestLength > 1_000_000 || offset > file.size) throw new Error("Invalid project manifest");
  const manifest = JSON.parse(decoder.decode(await file.slice(headerSize, offset).arrayBuffer()));
  if (manifest?.version !== 1 || !Array.isArray(manifest.entries) || manifest.entries.length !== SLOT_COUNT) {
    throw new Error("Unsupported project version");
  }
  let end = offset;
  for (const entry of manifest.entries) {
    validateEntry(entry);
    if (entry) {
      if (entry.size > file.size - end) throw new Error("Truncated project");
      end += entry.size;
    }
  }
  if (end !== file.size) throw new Error("Invalid project size");
  const restored = [];
  try {
    for (const entry of manifest.entries) {
      if (entry === null) {
        restored.push(null);
        continue;
      }
      const original = new File([file.slice(offset, offset + entry.size)], entry.name, { type: entry.type });
      restored.push(await loadPhoto(original, entry.crop));
      offset += entry.size;
    }
    return restored;
  } catch (error) {
    restored.forEach((photo) => { if (photo) URL.revokeObjectURL(photo.url); });
    throw error;
  }
}

saveButton.addEventListener("click", saveProject);
openButton.addEventListener("click", () => projectInput.click());
projectInput.addEventListener("change", () => {
  const file = projectInput.files[0];
  projectInput.value = "";
  if (!file) return;
  void doFileOperation(async () => {
    const restored = await readProject(file);
    restored.forEach((photo, index) => updateSlot(index, photo));
    showNotice("Проект открыт");
  }, "Не удалось открыть проект. Выберите исправный файл .fotoalbum.");
});

function renderPage() {
  const canvas = document.createElement("canvas");
  canvas.width = PAGE_WIDTH;
  canvas.height = PAGE_HEIGHT;
  const context = canvas.getContext("2d", { alpha: false });
  context.fillStyle = "#fff";
  context.fillRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
  context.imageSmoothingQuality = "high";
  slots.forEach((photo, index) => {
    if (!photo) return;
    const x = (index % 2) * CELL_WIDTH;
    const y = Math.floor(index / 2) * CELL_HEIGHT;
    const area = cropGeometry(photo.image, photo.crop, CELL_WIDTH, CELL_HEIGHT);
    context.save();
    context.beginPath();
    context.rect(x, y, CELL_WIDTH, CELL_HEIGHT);
    context.clip();
    context.translate(x + area.centerX, y + area.centerY);
    context.rotate(area.radians);
    context.drawImage(photo.image, -area.width / 2, -area.height / 2, area.width, area.height);
    context.restore();
  });
  return canvas;
}

function pngChunkCRC(bytes) {
  let crc = -1;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return ~crc >>> 0;
}

async function createPng(canvas) {
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("PNG encoding failed");
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer);
  // Replace the canvas encoder's resolution with 300 dpi (11811 pixels per meter).
  const density = new Uint8Array(21);
  const densityView = new DataView(density.buffer);
  densityView.setUint32(0, 9);
  density.set(encoder.encode("pHYs"), 4);
  densityView.setUint32(8, 11811);
  densityView.setUint32(12, 11811);
  density[16] = 1;
  densityView.setUint32(17, pngChunkCRC(density.subarray(4, 17)));
  const parts = [bytes.subarray(0, 8)];
  for (let start = 8; start < bytes.length;) {
    const end = start + 12 + view.getUint32(start);
    const type = view.getUint32(start + 4);
    if (type !== 0x70485973) parts.push(bytes.subarray(start, end)); // pHYs
    if (type === 0x49484452) parts.push(density); // IHDR
    start = end;
  }
  return new Blob(parts, { type: "image/png" });
}

async function createPdf(canvas) {
  const pixels = canvas.getContext("2d").getImageData(0, 0, PAGE_WIDTH, PAGE_HEIGHT).data;
  const rgb = new Uint8Array(PAGE_WIDTH * PAGE_HEIGHT * 3);
  for (let source = 0, target = 0; source < pixels.length; source += 4, target += 3) {
    rgb[target] = pixels[source];
    rgb[target + 1] = pixels[source + 1];
    rgb[target + 2] = pixels[source + 2];
  }
  const compressed = typeof CompressionStream === "function";
  const image = compressed
    ? new Uint8Array(await new Response(new Blob([rgb]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer())
    : rgb;
  const width = (210 * 72 / 25.4).toFixed(6);
  const height = (297 * 72 / 25.4).toFixed(6);
  const content = `q\n${width} 0 0 ${height} 0 0 cm\n/Photo Do\nQ\n`;
  const parts = [];
  const offsets = [0];
  let length = 0;

  function append(value) {
    const bytes = typeof value === "string" ? encoder.encode(value) : value;
    parts.push(bytes);
    length += bytes.length;
  }

  function object(...body) {
    const number = offsets.length;
    offsets.push(length);
    append(`${number} 0 obj\n`);
    body.forEach(append);
    append("\nendobj\n");
  }

  append("%PDF-1.4\n");
  append(Uint8Array.of(37, 226, 227, 207, 211, 10));
  object("<< /Type /Catalog /Pages 2 0 R >>");
  object("<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  object(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /XObject << /Photo 5 0 R >> >> /Contents 4 0 R >>`);
  object(`<< /Length ${content.length} >>\nstream\n${content}endstream`);
  const filter = compressed ? " /Filter /FlateDecode" : "";
  object(`<< /Type /XObject /Subtype /Image /Width ${PAGE_WIDTH} /Height ${PAGE_HEIGHT} /ColorSpace /DeviceRGB /BitsPerComponent 8${filter} /Length ${image.length} >>\nstream\n`, image, "\nendstream");
  const xref = length;
  append(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  offsets.slice(1).forEach((offset) => append(`${String(offset).padStart(10, "0")} 00000 n \n`));
  append(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: "application/pdf" });
}

const formatButtons = [...exportDialog.querySelectorAll("[data-format]")];
exportButton.addEventListener("click", () => {
  if (exporting) return;
  exportStatus.textContent = "";
  exportDialog.showModal();
});
formatButtons.forEach((button) => {
  button.addEventListener("click", async () => {
    exporting = true;
    formatButtons.forEach((option) => { option.disabled = true; });
    exportStatus.textContent = "Готовим файл…";
    let canvas;
    try {
      // Give the browser a frame to show progress before rendering the full sheet.
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      if (!exportDialog.open) return;
      canvas = renderPage();
      const format = button.dataset.format;
      const blob = format === "pdf" ? await createPdf(canvas) : await createPng(canvas);
      if (exportDialog.open) {
        download(blob, `Фотоальбом-A4.${format}`);
        exportStatus.textContent = "Файл готов.";
      }
    } catch (error) {
      exportStatus.textContent = "Не удалось подготовить файл. Попробуйте ещё раз.";
    } finally {
      if (canvas) canvas.width = 0;
      exporting = false;
      formatButtons.forEach((option) => { option.disabled = false; });
    }
  });
});
syncControls();
