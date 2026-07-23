import os
import random
from concurrent.futures import ThreadPoolExecutor, wait, FIRST_COMPLETED

import numpy as np
from PIL import Image

import folder_paths

try:
    from comfy.utils import ProgressBar
except Exception:  # pragma: no cover - ComfyUI always ships this
    ProgressBar = None


class VideoReview:
    """RV-style A/B review player.

    Writes preview frames to ComfyUI's temp directory and hands the file
    references to the frontend widget via the `ui` dict. Pure review sink:
    no graph outputs.
    """

    CATEGORY = "image/video"
    FUNCTION = "review"
    RETURN_TYPES = ()
    OUTPUT_NODE = True

    # Make the node discoverable under the terms people actually search for.
    SEARCH_ALIASES = [
        "video compare", "compare video", "video comparison", "compare",
        "a/b compare", "ab compare", "wipe", "video wipe", "difference",
        "side by side", "video review", "review", "player", "rv",
        "km video review", "km", "video review a/b",
    ]

    # Dropdown label -> internal encoder key. Labels carry the quality tier so
    # the fidelity/speed trade-off is obvious in the UI.
    PREVIEW_FORMATS = {
        "jpeg (low quality)": "jpeg",
        "webp (mid quality)": "webp",
        "webp lossless (best quality)": "webp_lossless",
    }
    DEFAULT_PREVIEW_FORMAT = "jpeg (low quality)"

    # Playback resolution = scale factor applied to the source when generating
    # preview frames. < 1 downscales (faster/lighter); > 1 upscales (no extra
    # detail — just bigger previews).
    PLAYBACK_RES = {
        "0.25": 0.25,
        "0.5": 0.5,
        "1:1": 1.0,
    }
    DEFAULT_PLAYBACK_RES = "1:1"

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "images_a": ("IMAGE",),
            },
            "optional": {
                "images_b": ("IMAGE",),
                # Input name is "Base fps" (with a space) so it displays that way on
                # the node; it is received via **kwargs since it is not a valid
                # Python identifier.
                "Base fps": ("FLOAT", {"default": 24.0, "min": 1.0, "max": 120.0, "step": 1.0,
                                       "tooltip": "Base playback rate of the review player (the live rate can be changed in the player)."}),
                "preview_format": (list(cls.PREVIEW_FORMATS.keys()),
                                   {"default": cls.DEFAULT_PREVIEW_FORMAT,
                                    "tooltip": "How preview frames are encoded for the browser. jpeg is fastest to load; webp lossless is pixel-exact but slowest."}),
                "quality": ("INT", {"default": 90, "min": 1, "max": 100,
                                    "tooltip": "Encode quality for jpeg / webp. Ignored for webp lossless."}),
                # Space in the name (received via **kwargs) so it displays as
                # "Playback resolution".
                "Playback resolution": (list(cls.PLAYBACK_RES.keys()),
                                        {"default": cls.DEFAULT_PLAYBACK_RES,
                                         "tooltip": "Scale the preview frames relative to the source. Lower = faster load and less memory; higher just makes bigger previews (no extra detail)."}),
            },
        }

    def review(self, images_a, images_b=None, preview_format=None,
               quality=90, **kwargs):
        fps = float(kwargs.get("Base fps", 24.0))
        # Map the descriptive dropdown label to the internal encoder key.
        fmt = self.PREVIEW_FORMATS.get(preview_format, "jpeg")
        scale = self.PLAYBACK_RES.get(kwargs.get("Playback resolution", "1:1"), 1.0)
        # Fresh id per execution so re-runs never overwrite files the browser
        # may still be fetching from a previous run.
        run_id = "".join(random.choices("abcdefghijklmnopqrstuvwxyz0123456789", k=6))
        # Node execution progress bar (the green bar on the node, like VHS) so the
        # encode wait is visible. Counts every frame across both streams.
        total = int(images_a.shape[0]) + (int(images_b.shape[0]) if images_b is not None else 0)
        pbar = ProgressBar(total) if ProgressBar else None
        # Encoding lossless WebP is the dominant cost and is CPU-bound C code that
        # RELEASES the GIL, so a thread pool gives a near-linear speedup (49 frames
        # of detailed 4K footage: minutes serial -> tens of seconds threaded).
        workers = min(12, (os.cpu_count() or 4))
        with ThreadPoolExecutor(max_workers=workers) as ex:
            a_frames = self._save_batch(images_a, f"vr_{run_id}_a", fmt,
                                        quality, scale, ex, workers, pbar)
            b_frames = []
            if images_b is not None:
                b_frames = self._save_batch(images_b, f"vr_{run_id}_b", fmt,
                                            quality, scale, ex, workers, pbar)
        def prev_dim(images):
            w, h = int(images.shape[2]), int(images.shape[1])
            return [max(1, round(w * scale)), max(1, round(h * scale))]

        # Deliberately NOT using the "images" key: that would trigger the
        # frontend's default preview overlay on top of our player widget.
        return {"ui": {
            "a_frames": a_frames,
            "b_frames": b_frames,
            "fps": [fps],
            "a_size": [[int(images_a.shape[2]), int(images_a.shape[1])]],
            "b_size": [[int(images_b.shape[2]), int(images_b.shape[1])]] if images_b is not None else [],
            # Actual encoded preview resolution (source x playback scale).
            "a_prev": [prev_dim(images_a)],
            "b_prev": [prev_dim(images_b)] if images_b is not None else [],
        }}

    def _save_batch(self, images, prefix, fmt, quality, scale, ex, workers, pbar=None):
        output_dir = folder_paths.get_temp_directory()
        full_folder, filename, counter, subfolder, _ = folder_paths.get_save_image_path(
            prefix, output_dir, images.shape[2], images.shape[1]
        )
        ext = "webp" if fmt.startswith("webp") else "jpg"
        if fmt == "webp_lossless":
            save_kwargs = dict(format="WEBP", lossless=True, method=2)
        elif fmt == "webp":
            save_kwargs = dict(format="WEBP", quality=quality)
        else:
            save_kwargs = dict(format="JPEG", quality=quality)

        n = int(images.shape[0])
        results = [None] * n
        # Bound in-flight encodes so peak memory stays at a couple of frames per
        # worker rather than the whole (decoded) batch.
        max_outstanding = max(2, workers * 2)
        pending = set()

        def tick(futures):
            for d in futures:
                d.result()  # surface any encode error
                if pbar is not None:
                    pbar.update(1)

        for i in range(n):
            # Tensor -> uint8 numpy conversion stays on the main thread: .cpu()
            # touches the CUDA context, which must not be hit from worker threads.
            arr = (images[i].cpu().numpy() * 255.0).clip(0, 255).astype(np.uint8)
            img = Image.fromarray(arr)
            if fmt == "jpeg" and img.mode != "RGB":
                img = img.convert("RGB")
            if scale != 1.0:
                w, h = img.size
                img = img.resize((max(1, round(w * scale)), max(1, round(h * scale))), Image.LANCZOS)
            file = f"{filename}_{counter + i:05}_.{ext}"
            path = os.path.join(full_folder, file)
            results[i] = {"filename": file, "subfolder": subfolder, "type": "temp"}
            pending.add(ex.submit(img.save, path, **save_kwargs))
            if len(pending) >= max_outstanding:
                done, pending = wait(pending, return_when=FIRST_COMPLETED)
                tick(done)
        tick(pending)
        return results


NODE_CLASS_MAPPINGS = {"VideoReview": VideoReview}
NODE_DISPLAY_NAME_MAPPINGS = {"VideoReview": "Video Review (A/B)"}
