import os
import random

import numpy as np
from PIL import Image

import folder_paths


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

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "images_a": ("IMAGE",),
            },
            "optional": {
                "images_b": ("IMAGE",),
                "fps": ("FLOAT", {"default": 24.0, "min": 1.0, "max": 120.0, "step": 1.0,
                                  "tooltip": "Initial playback rate of the review player."}),
                "preview_format": (["webp_lossless", "webp", "jpeg"], {"default": "webp_lossless"}),
                "quality": ("INT", {"default": 90, "min": 1, "max": 100,
                                    "tooltip": "Encode quality for webp/jpeg. Ignored for webp_lossless."}),
                "max_size": ("INT", {"default": 0, "min": 0, "max": 8192, "step": 64,
                                     "tooltip": "If > 0, downscale preview frames so the longest side fits this size. 0 keeps original resolution."}),
            },
        }

    def review(self, images_a, images_b=None, fps=24.0, preview_format="webp_lossless",
               quality=90, max_size=0):
        # Fresh id per execution so re-runs never overwrite files the browser
        # may still be fetching from a previous run.
        run_id = "".join(random.choices("abcdefghijklmnopqrstuvwxyz0123456789", k=6))
        a_frames = self._save_batch(images_a, f"vr_{run_id}_a", preview_format, quality, max_size)
        b_frames = []
        if images_b is not None:
            b_frames = self._save_batch(images_b, f"vr_{run_id}_b", preview_format, quality, max_size)
        # Deliberately NOT using the "images" key: that would trigger the
        # frontend's default preview overlay on top of our player widget.
        return {"ui": {
            "a_frames": a_frames,
            "b_frames": b_frames,
            "fps": [float(fps)],
            "a_size": [[int(images_a.shape[2]), int(images_a.shape[1])]],
            "b_size": [[int(images_b.shape[2]), int(images_b.shape[1])]] if images_b is not None else [],
        }}

    def _save_batch(self, images, prefix, fmt, quality, max_size):
        output_dir = folder_paths.get_temp_directory()
        full_folder, filename, counter, subfolder, _ = folder_paths.get_save_image_path(
            prefix, output_dir, images.shape[2], images.shape[1]
        )
        ext = "webp" if fmt.startswith("webp") else "jpg"
        results = []
        for i in range(images.shape[0]):
            # One frame materialized at a time keeps peak memory at a single
            # frame instead of a second full batch copy.
            arr = (images[i].cpu().numpy() * 255.0).clip(0, 255).astype(np.uint8)
            img = Image.fromarray(arr)
            if fmt == "jpeg" and img.mode != "RGB":
                img = img.convert("RGB")
            if max_size > 0 and max(img.size) > max_size:
                img.thumbnail((max_size, max_size), Image.LANCZOS)
            file = f"{filename}_{counter:05}_.{ext}"
            path = os.path.join(full_folder, file)
            if fmt == "webp_lossless":
                img.save(path, format="WEBP", lossless=True, method=2)
            elif fmt == "webp":
                img.save(path, format="WEBP", quality=quality)
            else:
                img.save(path, format="JPEG", quality=quality)
            results.append({"filename": file, "subfolder": subfolder, "type": "temp"})
            counter += 1
        return results


NODE_CLASS_MAPPINGS = {"VideoReview": VideoReview}
NODE_DISPLAY_NAME_MAPPINGS = {"VideoReview": "Video Review (A/B)"}
