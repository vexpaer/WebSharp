import schema from "../../contracts/request.schema.json";

export const protocolVersion = schema.properties.v.const;
export const operations = new Map(
  schema.properties.op.oneOf.map((spec) => [spec.const, spec]),
);
