import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ImagePlus, Trash2 } from 'lucide-react';
import api from '../api/client.js';
import { useToast } from '../context/ToastContext.jsx';
import { Button, Card, ConfirmDialog, Spinner } from './ui.jsx';

const MAX_UPLOAD_BYTES = 1024 * 1024;

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ img, url });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(`${file.name} is not a photo this browser can read`));
    };
    img.src = url;
  });
}

/** Shrinks a photo in the browser (longest side 1600px, JPEG) so uploads are small and quick. */
export async function resizePhoto(file) {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error(`${file.name}: use a JPEG, PNG or WebP photo`);
  const { img, url } = await loadImage(file);
  try {
    for (const [side, quality] of [[1600, 0.82], [1280, 0.75], [1024, 0.7]]) {
      const scale = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.naturalWidth * scale);
      canvas.height = Math.round(img.naturalHeight * scale);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      if ((dataUrl.length - dataUrl.indexOf(',') - 1) * 0.75 <= MAX_UPLOAD_BYTES) return dataUrl;
    }
    throw new Error(`${file.name} is too large even after resizing`);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Owner-only: photos shown in the gallery on the gym's public page. */
export default function GalleryManager({ publicUrl, publicEnabled }) {
  const toast = useToast();
  const [images, setImages] = useState([]);
  const [max, setMax] = useState(12);
  const [previews, setPreviews] = useState({});
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState('');
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(null);
  const fileInput = useRef(null);
  const previewRef = useRef({});

  const load = useCallback(async () => {
    try {
      const { data } = await api.get('/settings/gallery');
      setImages(data.images);
      setMax(data.max);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not load gallery photos');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    load();
  }, [load]);

  // Previews come through the owner's signed-in API, so they show even while the public page is off.
  // A finished download is always shown while the manager is mounted: the photo list can be replaced
  // while a download is in flight (e.g. a second load), and that must not drop the preview.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      Object.values(previewRef.current).forEach((url) => url !== 'loading' && URL.revokeObjectURL(url));
      previewRef.current = {};
    };
  }, []);

  useEffect(() => {
    images.forEach((image) => {
      const key = image.url;
      if (previewRef.current[key]) return;
      previewRef.current[key] = 'loading';
      api
        .get(`/settings/gallery/${image._id}/image`, { responseType: 'blob' })
        .then(({ data }) => {
          if (!mounted.current || previewRef.current[key] !== 'loading') return;
          const url = URL.createObjectURL(data);
          previewRef.current[key] = url;
          setPreviews((cur) => ({ ...cur, [key]: url }));
        })
        .catch(() => {
          delete previewRef.current[key];
        });
    });
  }, [images]);

  async function upload(files) {
    const list = Array.from(files || []).slice(0, Math.max(0, max - images.length));
    if (!list.length) {
      if (files?.length) toast.error(`You can show up to ${max} photos. Remove one first.`);
      return;
    }
    let added = 0;
    for (const [index, file] of list.entries()) {
      setUploading(`Uploading ${index + 1} of ${list.length}…`);
      try {
        const image = await resizePhoto(file);
        const { data } = await api.post('/settings/gallery', { image, caption: '' });
        setImages((cur) => [...cur, data]);
        added += 1;
      } catch (err) {
        toast.error(err.response?.data?.message || err.message || `Could not upload ${file.name}`);
      }
    }
    setUploading('');
    if (fileInput.current) fileInput.current.value = '';
    if (added) toast.success(`${added} photo${added === 1 ? '' : 's'} added`);
  }

  async function saveCaption(image, caption) {
    if (caption === image.caption) return;
    try {
      const { data } = await api.patch(`/settings/gallery/${image._id}`, { caption });
      setImages((cur) => cur.map((i) => (i._id === image._id ? { ...data, url: i.url } : i)));
      toast.success('Caption saved');
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not save the caption');
    }
  }

  async function move(index, step) {
    const next = [...images];
    const [item] = next.splice(index, 1);
    next.splice(index + step, 0, item);
    setBusy(true);
    try {
      const { data } = await api.post('/settings/gallery/reorder', { ids: next.map((i) => i._id) });
      setImages(data.images.map((i) => ({ ...i, url: next.find((n) => n._id === i._id)?.url || i.url })));
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not reorder photos');
      load();
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    try {
      await api.delete(`/settings/gallery/${removing._id}`);
      setImages((cur) => cur.filter((i) => i._id !== removing._id));
      toast.success('Photo removed');
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not remove the photo');
    } finally {
      setRemoving(null);
      setBusy(false);
    }
  }

  return (
    <Card className="p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold">Public page gallery</h2>
          <p className="mt-1 text-sm text-slate-500">
            Photos of your gym for your public page. The first photo is also the large header image. Up to {max} photos;
            they are resized automatically.
          </p>
          {!publicEnabled && <p className="mt-1 text-sm text-amber-700 dark:text-amber-300">Your public page is switched off, so visitors can't see these yet.</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          {publicUrl && publicEnabled && (
            <a href={publicUrl} target="_blank" rel="noreferrer" className="inline-flex items-center rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800">
              View public page
            </a>
          )}
          <input
            ref={fileInput}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            multiple
            className="hidden"
            aria-label="Choose gallery photos"
            onChange={(e) => upload(e.target.files)}
          />
          <Button type="button" disabled={Boolean(uploading) || images.length >= max} onClick={() => fileInput.current?.click()}>
            {uploading ? <Spinner /> : <ImagePlus size={16} />} {uploading || 'Add photos'}
          </Button>
        </div>
      </div>

      {loading ? (
        <p className="mt-4 text-sm text-slate-500">Loading photos…</p>
      ) : images.length === 0 ? (
        <button
          type="button"
          onClick={() => fileInput.current?.click()}
          className="mt-4 flex w-full flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-slate-300 px-6 py-10 text-sm text-slate-500 hover:border-accent hover:text-accent dark:border-slate-700"
        >
          <ImagePlus size={28} />
          No photos yet. Add photos of your floor, equipment, classes or reception.
        </button>
      ) : (
        <ul className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {images.map((image, index) => (
            <li key={image._id} className="overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-800">
              <div className="relative aspect-[4/3] bg-slate-100 dark:bg-slate-800">
                {previews[image.url] && previews[image.url] !== 'loading' ? (
                  <img src={previews[image.url]} alt={image.caption || `Gallery photo ${index + 1}`} className="h-full w-full object-cover" />
                ) : (
                  <div className="flex h-full items-center justify-center text-xs text-slate-400">Loading…</div>
                )}
                {index === 0 && <span className="absolute left-2 top-2 rounded-full bg-accent px-2 py-0.5 text-xs font-semibold text-white">Header photo</span>}
              </div>
              <div className="space-y-2 p-3">
                <input
                  aria-label={`Caption for photo ${index + 1}`}
                  defaultValue={image.caption}
                  maxLength={120}
                  placeholder="Caption (optional)"
                  onBlur={(e) => saveCaption(image, e.target.value.trim())}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
                <div className="flex items-center justify-between">
                  <div className="flex gap-1">
                    <Button type="button" variant="ghost" className="px-2 py-1" aria-label="Move photo earlier" disabled={busy || index === 0} onClick={() => move(index, -1)}>
                      <ArrowLeft size={16} />
                    </Button>
                    <Button type="button" variant="ghost" className="px-2 py-1" aria-label="Move photo later" disabled={busy || index === images.length - 1} onClick={() => move(index, 1)}>
                      <ArrowRight size={16} />
                    </Button>
                  </div>
                  <Button type="button" variant="ghost" className="px-2 py-1 text-red-600" aria-label="Remove photo" disabled={busy} onClick={() => setRemoving(image)}>
                    <Trash2 size={16} />
                  </Button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-xs text-slate-500">{images.length} of {max} photos</p>
      <ConfirmDialog
        open={Boolean(removing)}
        title="Remove this photo?"
        body="It will disappear from your public page."
        confirmLabel={busy ? 'Removing…' : 'Remove photo'}
        danger
        onClose={() => setRemoving(null)}
        onConfirm={remove}
      />
    </Card>
  );
}
