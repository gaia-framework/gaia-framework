import assert from "node:assert/strict";
import { it as test } from "mocha";
import { containsInlineStructuredMedia } from "../../../acceptance/providers/support/StructuredMediaGuard.ts";

test("detects OpenAI input_image data URLs", () => {
    assert.equal(containsInlineStructuredMedia({
        input: [{
                type: "input_image",
                image_url: "data:image/png;base64,aW1hZ2U=",
            }],
    }), true);
});

test("does not reject canonical media IDs or remote image URLs", () => {
    assert.equal(containsInlineStructuredMedia({ type: "image", mediaId: "media-1" }), false);
    assert.equal(containsInlineStructuredMedia({
        type: "input_image",
        image_url: "https://example.test/image.png",
    }), false);
});
