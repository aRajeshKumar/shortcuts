//! WhatsApp media and inbound-image rules: raster signatures, outbound
//! attachment validation and the user-safe image and attachment error texts.

/// Whether the MIME type names an image the bridge accepts (lowercase only).
pub fn is_raster_image_mime_type(mime_type: &str) -> bool {
    matches!(mime_type, "image/png" | "image/jpeg" | "image/gif" | "image/webp")
}

/// Whether the leading bytes match the declared raster image type.
pub fn has_raster_image_signature(mime_type: &str, data: &[u8]) -> bool {
    match mime_type {
        "image/png" => data.starts_with(&[137, 80, 78, 71, 13, 10, 26, 10]),
        "image/jpeg" => data.starts_with(&[255, 216, 255]),
        "image/gif" => data.starts_with(b"GIF87a") || data.starts_with(b"GIF89a"),
        "image/webp" => data.len() >= 12 && &data[0..4] == b"RIFF" && &data[8..12] == b"WEBP",
        _ => false,
    }
}

/// Safe to show to users: never includes provider bodies, URLs or credentials.
pub fn image_download_error_message(code: &str) -> Option<&'static str> {
    Some(match code {
        "unsupported" => "Unsupported image. Send a PNG, JPEG, GIF or WebP image.",
        "size-limit" => "Image is too large. Send a smaller image.",
        "timeout" => "Image download timed out. Send the image again.",
        "cancelled" => "Image download was cancelled. Send the image again.",
        "download" => "Could not download the image. Send the image again.",
        "access-denied" => {
            "Image access was denied. Check read permissions or paste the image directly into the message."
        }
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: [u8; 8] = [137, 80, 78, 71, 13, 10, 26, 10];

    #[test]
    fn signatures() {
        assert!(has_raster_image_signature("image/png", &PNG));
        assert!(has_raster_image_signature("image/jpeg", &[255, 216, 255, 0]));
        assert!(has_raster_image_signature("image/gif", b"GIF89a.."));
        assert!(has_raster_image_signature("image/webp", b"RIFF\0\0\0\0WEBPx"));
        assert!(!has_raster_image_signature("image/webp", b"RIFF"));
        assert!(!has_raster_image_signature("image/png", b"GIF89a"));
        assert!(!has_raster_image_signature("image/svg+xml", b"<svg"));
        assert!(!is_raster_image_mime_type("IMAGE/PNG"));
    }

    #[test]
    fn error_messages() {
        assert!(image_download_error_message("timeout").is_some());
        assert!(image_download_error_message("nope").is_none());
    }
}
