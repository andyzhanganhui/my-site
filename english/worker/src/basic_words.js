// 临时基础词白名单：功能词和最常见的基础词，用于判断短文里的"新词"。
// 来源：开发者整理，【不是】课标词表。上线前由 data-curator 换成课标（2022 年版）小学词表和学生已掌握词。
export const BASIC_WORDS = new Set(`
a an the and or but so if because when then than as at in on of to for from with by about into over under up down out off
i me my mine you your yours he him his she her hers it its we us our they them their this that these those there here
what who whom whose which where why how all some any many much more most few little no not none every each other another
be am is are was were been being do does did done have has had having can could will would shall should may might must
go goes went gone come came get got make made take took give gave see saw seen look looked say said tell told know knew
think thought want like liked love help play played work worked live lived read write wrote run ran walk walked eat ate
drink sleep sit stand open close find found keep put let begin began stop start feel felt hear heard ask answer call
day days week year time morning afternoon evening night today tomorrow yesterday now ago always often usually sometimes never
man woman boy girl child children people friend friends family mother father mum dad brother sister teacher student students
school class classroom home house room door window table desk chair book books bag pen water food tea milk apple
city town street park shop car bus bike train road way world country place
good bad big small long short old new young happy sad hot cold warm nice great right wrong first last next one two three
four five six seven eight nine ten hundred very too also only just still again well back away together really
yes no ok okay please thank thanks sorry hello hi oh mr mrs miss
name names thing things part number lot lots kind
red blue green yellow black white face hand hands arm arms eye eyes head hair window windows sun rain wind
`.split(/\s+/).filter(Boolean));
