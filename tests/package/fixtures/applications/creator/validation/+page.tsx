import { treaty } from "@elysia/eden";
import { withAeolia } from "@hesperia/elysia/client";
import type { App } from "../../server.ts";
import { api as nativeApi } from "../../client.ts";

type StandardSchema<Input, Output> = {
  readonly "~standard": {
    readonly version: 1;
    readonly vendor: string;
    readonly types?: {
      readonly input: Input;
      readonly output: Output;
    };
    readonly validate: (
      value: unknown,
    ) => { readonly value: Output } | { readonly issues: readonly { readonly message: string }[] };
  };
};

type IsAssignable<From, To> = [From] extends [To] ? true : false;

type Equal<Left, Right> =
  IsAssignable<Left, Right> extends true ? IsAssignable<Right, Left> : false;

type Assert<Condition extends true> = Condition;

type ExpectedNote = { readonly id: number; readonly text: string };

type NativeNotesQuery = ReturnType<typeof nativeApi.api.notes.get>;

type NativeNotesValue = ReturnType<NativeNotesQuery["value"]>;

type NativeCreateTask = ReturnType<typeof nativeApi.api.notes.post>;

type NativeCreateRequest = Parameters<NativeCreateTask["run"]>[0];

type NativeCreateResult = Awaited<ReturnType<NativeCreateTask["run"]>>;

type ValidatedNotes = { readonly rows: readonly ExpectedNote[] } | Response | undefined;

type ValidatedCreate = { readonly receipt: string } | Response;

type AlternateCreate = { readonly acknowledgement: string } | Response;

function schema<Input, Output>(
  vendor: string,
  validate: StandardSchema<Input, Output>["~standard"]["validate"],
): StandardSchema<Input, Output> {
  return { "~standard": { version: 1, vendor, validate } };
}

function invalid(message: string): { readonly issues: readonly { readonly message: string }[] } {
  return { issues: [{ message }] };
}

function isExpectedNote(value: unknown): value is ExpectedNote {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    typeof value.id === "number" &&
    "text" in value &&
    typeof value.text === "string"
  );
}

const notesOutput = schema<NativeNotesValue, ValidatedNotes>(
  "creator-installed-notes-output",
  (value) => {
    if (value === undefined || value instanceof Response) return { value };

    if (!Array.isArray(value)) return invalid("Notes output must be an array");

    const rows = value.filter(isExpectedNote);

    if (rows.length !== value.length) return invalid("Notes output contained an invalid note");

    return { value: { rows } };
  },
);

const createInput = schema<string, NativeCreateRequest>(
  "creator-installed-create-input",
  (value) => {
    if (typeof value !== "string") return invalid("Create input must be text");

    return { value: { body: { text: value.trim() } } };
  },
);

const createOutput = schema<NativeCreateResult, ValidatedCreate>(
  "creator-installed-create-output",
  (value) => {
    if (value instanceof Response) return { value };

    if (!isExpectedNote(value)) return invalid("Create output must be a note");

    return { value: { receipt: `${value.id}:${value.text}` } };
  },
);

const replacementInput = schema<{ readonly content: string }, NativeCreateRequest>(
  "creator-installed-replacement-input",
  (value) => {
    if (typeof value !== "object" || value === null || !("content" in value))
      return invalid("Replacement input must contain content");

    if (typeof value.content !== "string") return invalid("Replacement content must be text");

    return { value: { body: { text: value.content.trim() } } };
  },
);

const alternateOutput = schema<NativeCreateResult, AlternateCreate>(
  "creator-installed-alternate-output",
  (value) => {
    if (value instanceof Response) return { value };

    if (!isExpectedNote(value)) return invalid("Alternate output must be a note");

    return { value: { acknowledgement: `${value.id}:${value.text}` } };
  },
);

const invalidNativeInput = schema<string, { readonly body: { readonly text: number } }>(
  "creator-installed-invalid-native-input",
  () => ({ value: { body: { text: 1 } } }),
);

const nativeClient = treaty<App>(globalThis.location.origin);

const validatedApi = withAeolia(nativeClient, {
  validation: {
    api: {
      notes: {
        get: { output: notesOutput },
        post: { input: createInput, output: createOutput },
      },
    },
  },
});

const perCallOnlyApi = withAeolia(nativeClient, { validation: {} });

function assertInstalledElysiaValidationTypes(): void {
  type _NativeNotesRetainResponseAndUndefined = Assert<
    Equal<NativeNotesValue, ExpectedNote[] | Response | undefined>
  >;
  type _NativeCreateRetainsResponse = Assert<Equal<NativeCreateResult, ExpectedNote | Response>>;

  const notes = validatedApi.api.notes.get();
  const notesValue = notes.value();
  const acceptedNotes: ValidatedNotes = notesValue;

  void acceptedNotes;

  if (notesValue !== undefined && !(notesValue instanceof Response)) {
    const rows: readonly ExpectedNote[] = notesValue.rows;

    void rows;

    // @ts-expect-error The default output schema replaces the native array with its checked view.
    const nativeRows: ExpectedNote[] = notesValue;

    void nativeRows;
  }

  const create = validatedApi.api.notes.post();
  const defaultRun = create.run(" installed raw note ");
  const defaultRunResult: PromiseLike<ValidatedCreate> = defaultRun;

  void defaultRunResult;

  // @ts-expect-error The default input schema accepts a string, not the native request object.
  create.run({ body: { text: "native request" } });

  // @ts-expect-error The transformed value no longer has the native note fields.
  const nativeRunResult: PromiseLike<NativeCreateResult> = defaultRun;

  void nativeRunResult;

  const replacementInputRun = create.run(
    { content: " replacement note " },
    { validation: { input: replacementInput } },
  );
  const replacementInputResult: PromiseLike<ValidatedCreate> = replacementInputRun;

  void replacementInputResult;

  const replacementOutputRun = create.run(" alternate output ", {
    validation: { output: alternateOutput },
  });
  const replacementOutputResult: PromiseLike<AlternateCreate> = replacementOutputRun;

  void replacementOutputResult;

  // @ts-expect-error The selected input schema replaces the default string raw domain.
  create.run("wrong raw domain", { validation: { input: replacementInput } });

  const perCallOnlyRun = perCallOnlyApi.api.notes
    .post()
    .run(
      { content: " per-call note " },
      { validation: { input: replacementInput, output: alternateOutput } },
    );
  const perCallOnlyResult: PromiseLike<AlternateCreate> = perCallOnlyRun;

  void perCallOnlyResult;

  // @ts-expect-error The empty default tree has no string input schema.
  perCallOnlyApi.api.notes.post().run("raw without a per-call schema");

  withAeolia(treaty<App>(globalThis.location.origin), {
    validation: {
      api: {
        notes: {
          post: {
            // @ts-expect-error Schema output must fit the installed native request body.
            input: invalidNativeInput,
          },
        },
      },
    },
  });
}

void assertInstalledElysiaValidationTypes;

export default function ValidationPage() {
  return (
    <main>
      <h1>Installed Elysia validation types</h1>
    </main>
  );
}
