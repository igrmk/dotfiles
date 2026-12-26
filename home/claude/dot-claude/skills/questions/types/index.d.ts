// One option of a question, as the AskUserQuestion dialog takes it
export type Option = {
  label: string
  // What picking it means, drawn dim under its label
  description?: string
}

// A question asked by or to the user, answered or not, as the model passed it
export type Question = {
  // Its number, such as `Q1`, kept for the whole conversation
  id: string
  question: string
  // A word or two naming what it is about, drawn as a chip in front of it, such as `[Merge]`
  header?: string
  // What it is about, in a sentence or two
  about?: string
  // Its options, the recommended one first; none for a question answered in words
  options: Option[]
  // Whether the user may pick more than one option
  multiSelect?: boolean
  // Whether the user asked it, so that it shows in User's Qs, which Claude answers in the chat
  isUsers?: boolean
  // Its answer, once it is answered, as sent from the pane or passed with the question;
  // empty for one the model passed as no longer to answer
  answer?: string
  // Whether the user sent its answer from the pane, for one Claude asked,
  // which Claude's Qs draws as written, and the model's answers in Markdown
  isSent?: boolean
  // Whether the answer the user sent from the pane has yet to enter as the user's prompt,
  // so that a prompt that does not enter, or a list put back before it entered, opens it again
  isEntering?: boolean
  // Whether the user has yet to read its answer, for one the user asked,
  // until the user marks it read in the pane
  isUnread?: boolean
  // The answer the user last read, while the answer that changed since is to read,
  // for User's Qs to draw the parts of it the user read dim, and the rest in full color
  readAnswer?: string
  // The call auto mode blocked, for a question the plugin put to the user about it:
  // its tool and the SHA-256 of its input as JSON, its fields in a set order,
  // but for the description Claude gave a Bash, PowerShell or Monitor command,
  // as its answer goes as the user's own act, which alone can allow the call
  call?: string
  // The blocked call whole, for a question about one while its answer has yet to enter,
  // which the open question draws and the user's Allow quotes:
  // its command, after its other fields
  // but the description of a Bash, PowerShell or Monitor command, each as JSON,
  // or else its input as JSON,
  // as auto mode reads a message as the user's approval only of the exact call it names;
  // none for a call longer than the pane draws whole, as the user approves only what it draws
  quote?: string
  // The blocked call cut, then the line that says why its question offers no Allow,
  // for a question about a call longer than the pane draws whole while its answer has yet to enter,
  // which the open question draws in place of the quote
  cut?: string
  // Where User's Qs draws a question the user asked whose words or answer changed,
  // as by a follow-up:
  // past every other place but below the next number,
  // so that it draws as the newest until a question asked after it or another one changed
  place?: number
  // When the pane first held it, in milliseconds since the epoch, which the pane draws by it
  askedAt?: number
  // Whether a rewind of the conversation went back past it, or past its answer,
  // so that the model no longer knows of it, which the pane marks
  isRewound?: boolean
}

declare module 'claude-code' {
  interface PluginState {
    questions: {
      // The questions the pane shows, answered or not, oldest first
      questions: Shaped<Question[]>
      // The labels the user picked, by question ID
      picks: Shaped<Record<string, string[]>>
      // The answer the user typed in a question's field, by question ID
      typed: Shaped<Record<string, string>>
      // The IDs of the oldest answered questions each pane dropped to keep the list within bounds,
      // by the pane's ID
      dropped: Shaped<Record<string, string[]>>
      // Whether the question dialog is open, where the user answers instead of in the panes
      dialog: Shaped<boolean>
      // Never written: a write that misses it
      // has the reads after it in a dispatch read the newest values
      moment: number
      // The panes in the order the plugin first found them placed, as their tabs follow it
      placedOrder: Shaped<string[]>
      // Whether Claude has passed the questions to the tool in this conversation,
      // so that an empty pane means no question rather than none passed yet
      filled: Shaped<boolean>
      // Whether a turn of the main conversation runs, while which an answer Claude owes spins
      turning: Shaped<boolean>
    }
  }
}
