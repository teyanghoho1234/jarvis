/*------------------------------------------------------------------------------------------------------------------------------------------------------


Copyright (C) 2023 Loki - Xer.
Licensed under the  GPL-3.0 License;
you may not use this file except in compliance with the License.
Jarvis - Loki-Xer 


------------------------------------------------------------------------------------------------------------------------------------------------------*/

const { System, isPrivate } = require("../lib/");
const { compress, getType } = require("./client/");

System({
    pattern: "compress",
    fromMe: isPrivate,
    desc: "compress images, pdf, zip, docx, json, css, js and more",
    type: "converter",
}, async (message, match) => {
    const quoted = message.quoted ? message.reply_message : null;
    const target = (message.image || message.document) ? message : (quoted && (quoted.image || quoted.document)) ? quoted : null;
    if (!target) return await message.reply("_*Reply to an image or document*_");
    const fileName = target.msg?.fileName || (target.image ? "image." + (target.msg?.mimetype?.split("/")[1] || "jpg") : "");
    if (getType(fileName) === "unsupported") return await message.reply("_*Unsupported file format*_");
    const quality = parseInt(match) || 80;
    try {
        const media = await message.downloadMediaMessage(target.msg);
        const { buffer, fileName: name, mimetype, before, after, saved } = await compress(media, fileName, quality);
        return await message.reply(buffer, { mimetype, fileName: name, caption: `*Before:* ${before}\n*After:* ${after}\n*Saved:* ${saved}%` }, "document");
    } catch (e) {
        return await message.reply("_*Failed to compress the file*_");
    }
});
