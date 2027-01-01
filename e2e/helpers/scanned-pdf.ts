/** A JPEG 2000 picture, 200 x 200, hex. */
const JPX =
  '0000000C6A5020200D0A870A00000014667479706A703220000000006A7032200000002D6A7032680000' +
  '001669686472000000C8000000C80003070700000000000F636F6C7201000000000010000000C86A7032' +
  '63FF4FFF51002F0000000000C8000000C80000000000000000000000C8000000C8000000000000000000' +
  '03070101070101070101FF52000C00000001000504040001FF5C00134040484850484850484850484850' +
  '484850FF640025000143726561746564206279204F70656E4A5045472076657273696F6E20322E352E34' +
  'FF90000A0000000000410001FF93CFB44414005C8AD9F3200006120CA9D61212FF7FDF80281150548AF3' +
  'DF80281150548AF3808080808080808080808080808080FFD9'

/**
 * One 200 x 200 page that pdf.js draws only with the files the build copies to `pdfjs/`: a fax scan
 * (black, 80 x 80 at 10, 10 from the top left), a JPEG 2000 picture (red, at 110, 10) and Japanese
 * text whose font is not in the file.
 */
export const SCANNED_PDF = `%PDF-1.5
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Kids [3 0 R] /Count 1 >>
endobj
3 0 obj
<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R
/Resources << /XObject << /Fax 5 0 R /Jpx 6 0 R >> /Font << /Cjk 7 0 R >> >> >>
endobj
4 0 obj
<< /Length 108 >>
stream
q 80 0 0 80 10 110 cm /Fax Do Q
q 80 0 0 80 110 110 cm /Jpx Do Q
BT /Cjk 30 Tf 10 50 Td <65E5672C8A9E> Tj ET
endstream
endobj
5 0 obj
<< /Type /XObject /Subtype /Image /Width 64 /Height 64 /ColorSpace /DeviceGray /BitsPerComponent 1
/Filter [/ASCIIHexDecode /CCITTFaxDecode]
/DecodeParms [null << /K -1 /Columns 64 /Rows 64 /BlackIs1 true >>] /Length 17 >>
stream
FFFFFFFFFFFFFFFF>
endstream
endobj
6 0 obj
<< /Type /XObject /Subtype /Image /Width 200 /Height 200 /ColorSpace /DeviceRGB /BitsPerComponent 8
/Filter [/ASCIIHexDecode /JPXDecode] /Length ${JPX.length + 1} >>
stream
${JPX}>
endstream
endobj
7 0 obj
<< /Type /Font /Subtype /Type0 /BaseFont /HeiseiMin-W3 /Encoding /UniJIS-UCS2-H /DescendantFonts [8 0 R] >>
endobj
8 0 obj
<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HeiseiMin-W3 /FontDescriptor 9 0 R
/CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >> >>
endobj
9 0 obj
<< /Type /FontDescriptor /FontName /HeiseiMin-W3 /Flags 4 /FontBBox [0 -200 1000 900]
/ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 >>
endobj
trailer
<< /Size 10 /Root 1 0 R >>
%%EOF`
