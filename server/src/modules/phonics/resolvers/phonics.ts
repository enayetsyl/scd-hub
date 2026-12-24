import { builder } from "../../../schema";
import { listPhonicsSounds, type PhonicsSoundDTO } from "../services/PhonicsService";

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
