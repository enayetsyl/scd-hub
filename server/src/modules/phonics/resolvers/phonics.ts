import { builder } from "../../../schema";
import { listPhonicsChants, listPhonicsSounds, type PhonicsChantDTO, type PhonicsSoundDTO } from "../services/PhonicsService";

const PhonicsSoundRef = builder.objectRef<PhonicsSoundDTO>("PhonicsSound").implement({
  fields: (t) => ({
    key: t.exposeString("key"),
    group: t.exposeInt("group"),
    order: t.exposeInt("order"),
    label: t.exposeString("label"),
    word: t.exposeString("word"),
    fileId: t.exposeString("fileId"),
    mime: t.exposeString("mime"),
  }),
});

builder.queryField("phonicsSounds", (t) =>
  t.field({
    type: [PhonicsSoundRef],
    description: "The phonics sound buttons, in teaching order.",
    authScopes: { hasPermission: "phonics:view" },
    resolve: (_root, _args, ctx) => listPhonicsSounds(ctx.auth!),
  }),
);

const PhonicsChantRef = builder.objectRef<PhonicsChantDTO>("PhonicsChant").implement({
  fields: (t) => ({
    key: t.exposeString("key"),
    group: t.exposeInt("group"),
    order: t.exposeInt("order"),
    label: t.exposeString("label"),
    word: t.exposeString("word"),
    lines: t.exposeStringList("lines"),
    fileId: t.exposeString("fileId", { nullable: true }),
  }),
});

builder.queryField("phonicsChants", (t) =>
  t.field({
    type: [PhonicsChantRef],
    description: "The class chant of each phonics sound, in teaching order.",
    authScopes: { hasPermission: "phonics:view" },
    resolve: (_root, _args, ctx) => listPhonicsChants(ctx.auth!),
  }),
);
